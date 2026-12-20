import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer } from "ws";
import { getUserAndSessionId } from "@/lib/auth/session";
import { getSessionTokenFromRequest } from "@/lib/realtime/utils";
import { processInboundMessage } from "@/lib/email/inbound";
import { processAgentDraftJob } from "@/lib/agent/jobs/utils";
import { processOutboundQueue, type OutboundQueueMessage } from "@/lib/email/send";
import { processWebhookRetry, type WebhookRetryMessage } from "@/lib/email/webhooks";
import { processImportJob } from "@/lib/import/jobs";
import { handleCraftBundleRequest, isCraftBundlePath } from "./runtime/craft-bundles";
import { handleDavRequest, isDavPath } from "@/lib/dav/handler";
import { handleDriveWebDavRequest, isDriveWebDavPath } from "@/lib/drive/webdav";
import { guardMtaStsHost, hostnameOf, isMtaStsHost } from "@/lib/deliverability/mta-sts";
import { isForeignHost } from "@/lib/sites/domains";
import { applyPendingMigrations } from "@/lib/migrations/service";
import { processPluginJob } from "@/lib/plugins/host";
import { applyPluginMigrations } from "@/lib/plugins/migrations";
import { isImportJobMessage, isInboundQueueMessage, isPluginJobMessage, isWebhookRetryMessage } from "../worker-utils";
import { createNodeRuntime } from "./runtime/env";
import { resolveMaxHeaderSize } from "./runtime/http-options";
import { isRealtimeOriginAllowed } from "./runtime/realtime-origin";
import { serveFetch } from "./runtime/fetch-adapter";
import { installPublicFetch } from "./runtime/public-fetch";
import { applyMigrations } from "./runtime/migrate";
import { startScheduler } from "./runtime/scheduler";
import { proxyHttpRequest, proxyWebSocketUpgrade, resolveServiceProxyTarget } from "./runtime/service-proxy";
import { CollabHub, parseCollabRoomPath } from "./runtime/collab-hub";
import { getDb } from "@/db";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive } from "@/lib/drive/utils";
import { startSmtpListener } from "./runtime/smtp";
import { startImapServer } from "./runtime/imap";

/**
 * The self-hosted entrypoint: one Node process serving the Next app, the
 * realtime WebSocket, the SMTP listener, the job queues and the backup
 * schedule, the same jobs worker.ts spreads across Cloudflare products.
 */
async function main() {
	const port = Number(process.env.PORT ?? 3000);
	const host = process.env.HOST ?? "0.0.0.0";
	const dev = process.env.NODE_ENV !== "production";
	installPublicFetch();
	const runtime = createNodeRuntime();
	const { env } = runtime;
	globalThis.__mailflareNodeEnv = env;

	const migrated = runtime.database
		? [
			...(await applyMigrations(runtime.database, resolve(process.env.MIGRATIONS_DIR ?? join(process.cwd(), "drizzle", "migrations")))),
			...(await applyPluginMigrations(env.DB, "sqlite")),
		]
		: (await applyPendingMigrations(env.DB)).applied;
	if (migrated.length) console.log(`Applied ${migrated.length} migration(s): ${migrated.join(", ")}`);

	runtime.inboundQueue.setConsumer(async (body) => {
		if (isInboundQueueMessage(body)) await processInboundMessage(env, body);
	});
	runtime.outboundQueue.setConsumer(async (body) => {
		if (isWebhookRetryMessage(body)) await processWebhookRetry(env, body as WebhookRetryMessage);
		else if (isImportJobMessage(body)) await processImportJob(env, body);
		else if (isPluginJobMessage(body)) await processPluginJob(env, body);
		else await processOutboundQueue(env, body as OutboundQueueMessage);
	});
	runtime.agentQueue.setConsumer(async (body) => {
		if (typeof body === "object" && body !== null && (body as { kind?: unknown }).kind === "agent.draft" && typeof (body as { jobId?: unknown }).jobId === "string") await processAgentDraftJob(env, (body as { jobId: string }).jobId);
	});

	// Persist jobs in the configured database (PostgreSQL/SQLite/MySQL) so restarts never drop mail.
	await Promise.all([
		runtime.inboundQueue.start(env.DB),
		runtime.outboundQueue.start(env.DB),
		runtime.agentQueue.start(env.DB),
	]);

	const app = next({ dev, dir: process.cwd(), hostname: host, port });
	const handle = app.getRequestHandler();
	await app.prepare();

	// Set TRUST_PROXY=1 when a reverse proxy terminates in front of this
	// process; the client IP it appended to x-forwarded-for is then trusted.
	// Direct exposure must leave it unset so only the socket IP is trusted.
	const trustProxy = ["1", "true", "yes"].includes((process.env.TRUST_PROXY ?? "").toLowerCase());

	const server = createServer({ maxHeaderSize: resolveMaxHeaderSize(process.env.MAX_HTTP_HEADER_SIZE) }, (request, response) => {
		// An mta-sts.<domain> host serves the policy file and nothing else of the app.
		const blocked = guardMtaStsHost({ hostname: hostnameOf(request.headers.host ?? ""), pathname: parse(request.url ?? "/").pathname ?? "/", method: request.method ?? "GET" });
		if (blocked) {
			void blocked.text().then((body) => {
				response.writeHead(blocked.status, Object.fromEntries(blocked.headers));
				response.end(request.method === "HEAD" ? undefined : body);
			});
			return;
		}
		// The only client IP that cannot be forged is the socket's. Next sees
		// re-serialized headers, so stamp the resolved IP into a private header
		// after removing every client-supplied forwarding header — otherwise a
		// direct attacker could rotate them to dodge the login rate limiter.
		const forwarded = request.headers["x-forwarded-for"];
		const hops = (Array.isArray(forwarded) ? forwarded.at(-1) : forwarded)
			?.split(",")
			.map((hop) => hop.trim())
			.filter(Boolean) ?? [];
		const clientIp = (trustProxy ? hops.at(-1) : undefined) ?? request.socket.remoteAddress;
		delete request.headers["cf-connecting-ip"];
		delete request.headers["x-forwarded-for"];
		delete request.headers["x-mailflare-client-ip"];
		if (clientIp) request.headers["x-mailflare-client-ip"] = clientIp;
		const parsedUrl = parse(request.url ?? "/", true);
		// A foreign host (a verified OpenSites domain, or any host that is not
		// the app's when APP_URL is set) only ever reaches Next, where the
		// proxy rewrites it to the published site or 404s — never DAV, the
		// service proxy, or Craft bundles.
		if (isForeignHost(hostnameOf(request.headers.host ?? ""), env.APP_URL)) {
			void handle(request, response, parsedUrl);
			return;
		}
		const proxyTarget = resolveServiceProxyTarget(parsedUrl.pathname ?? "", parsedUrl.search ?? "");
		if (proxyTarget) {
			proxyHttpRequest(request, response, proxyTarget);
			return;
		}
		// Craft WASM bundles: served precompressed (the .wasm files are 30–115 MB uncompressed).
		if (isCraftBundlePath(parsedUrl.pathname ?? "") && handleCraftBundleRequest(request, response, parsedUrl.pathname ?? "")) return;
		// CalDAV/CardDAV & Drive WebDAV: PROPFIND/MKCOL cannot be Next route handlers, so they are served before Next.
		if (isDavPath(parsedUrl.pathname ?? "")) return void serveFetch(handleDavRequest, request, response, env);
		if (isDriveWebDavPath(parsedUrl.pathname ?? "")) return void serveFetch(handleDriveWebDavRequest, request, response, env);
		void handle(request, response, parsedUrl);
	});

	const wss = new WebSocketServer({ noServer: true });
	const collabHub = new CollabHub();
	server.on("upgrade", (request, socket, head) => {
		if (isMtaStsHost(hostnameOf(request.headers.host ?? "")) || isForeignHost(hostnameOf(request.headers.host ?? ""), env.APP_URL)) {
			socket.destroy();
			return;
		}
		const parsedUpgrade = parse(request.url ?? "/");
		const pathname = parsedUpgrade.pathname ?? "";
		const upgradeProxy = resolveServiceProxyTarget(pathname, parsedUpgrade.search ?? "");
		if (upgradeProxy) {
			proxyWebSocketUpgrade(request, socket, head, upgradeProxy);
			return;
		}
		const collabRoomId = parseCollabRoomPath(pathname);
		if (pathname !== "/api/realtime" && !collabRoomId) {
			// Next's own dev-mode HMR socket, or anything else, is not ours.
			if (dev) app.getUpgradeHandler()(request, socket, head);
			else socket.destroy();
			return;
		}
		const authHeader = request.headers.authorization ?? "";
		const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
		// Native desktop clients authenticate via Bearer token without a browser Origin header.
		if (!bearerToken && !isRealtimeOriginAllowed(request.headers, { appUrl: env.APP_URL, trustProxy })) {
			socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
			socket.destroy();
			return;
		}
		const cookie = request.headers.cookie ?? "";
		const token = bearerToken || getSessionTokenFromRequest(new Request("http://localhost/", { headers: { cookie } }));
		void getUserAndSessionId(env, token).then(async (auth) => {
			if (!auth || auth.user.disabled || auth.user.deletedAt) {
				socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
				socket.destroy();
				return;
			}
			if (collabRoomId) {
				// Authorize the room: "file:<id>" requires Drive access to that
				// file (view-only peers may watch presence but not inject sync),
				// "craft:<app>" is a file-less sandbox any signed-in user may
				// join, everything else is refused. Without this, any account
				// could join any file's room and receive/inject document sync.
				const authorize = async (): Promise<{ canWrite: boolean } | null> => {
					if (collabRoomId.startsWith("craft:")) return { canWrite: true };
					if (!collabRoomId.startsWith("file:")) return null;
					const db = getDb(env);
					const item = await getDriveItem(db, collabRoomId.slice("file:".length));
					if (!item || item.kind !== "file") return null;
					const role = await getDriveRole(db, auth.user.id, item);
					if (!role) return null;
					return { canWrite: canEditDrive(role) };
				};
				const access = await authorize().catch(() => null);
				if (!access) {
					socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
					socket.destroy();
					return;
				}
				wss.handleUpgrade(request, socket, head, (ws) =>
					collabHub.attach(
						collabRoomId,
						ws,
						{
							id: auth.user.id,
							name: auth.user.name || auth.user.email,
							email: auth.user.email,
						},
						access,
					),
				);
				return;
			}
			wss.handleUpgrade(request, socket, head, (ws) => runtime.realtime.attach(auth.user.id, ws, auth.sessionId));
		}).catch((error) => {
			// A failed session lookup must not leave the socket hanging.
			console.error("Realtime session lookup failed", error);
			socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
			socket.destroy();
		});
	});

	server.listen(port, host, () => {
		console.log(`OpenWorkspace listening on http://${host}:${port} (data in ${runtime.dataDir})`);
	});

	const smtpPort = Number(process.env.SMTP_INBOUND_PORT ?? 25);
	if (smtpPort > 0) {
		startSmtpListener(env, runtime.mailer, {
			port: smtpPort,
			host: process.env.SMTP_INBOUND_HOST,
			maxSize: Number(process.env.SMTP_MAX_SIZE ?? 36 * 1024 * 1024),
			hostname: process.env.MAIL_HOSTNAME,
			tls: process.env.SMTP_TLS_KEY && process.env.SMTP_TLS_CERT ? { keyPath: process.env.SMTP_TLS_KEY, certPath: process.env.SMTP_TLS_CERT } : null,
		});
	}
	const imapPort = Number(process.env.IMAP_PORT ?? 0);
	const imapServer = imapPort > 0
		? startImapServer(env, {
			port: imapPort,
			host: process.env.IMAP_HOST,
			hostname: process.env.MAIL_HOSTNAME,
			tls:
				(process.env.IMAP_TLS_KEY || process.env.SMTP_TLS_KEY) &&
				(process.env.IMAP_TLS_CERT || process.env.SMTP_TLS_CERT)
					? {
						keyPath: (process.env.IMAP_TLS_KEY || process.env.SMTP_TLS_KEY)!,
						certPath: (process.env.IMAP_TLS_CERT || process.env.SMTP_TLS_CERT)!,
					}
					: null,
		})
		: null;
	const stopScheduler = startScheduler(env);

	const shutdown = () => {
		stopScheduler();
		imapServer?.close();
		runtime.inboundQueue.stop();
		runtime.outboundQueue.stop();
		runtime.agentQueue.stop();
		server.close(() => process.exit(0));
		setTimeout(() => process.exit(0), 5000).unref();
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
}

main().catch((error) => {
	console.error("OpenWorkspace failed to start", error);
	process.exit(1);
});
