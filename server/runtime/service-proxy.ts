import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { connect as netConnect } from "node:net";
import type { Duplex } from "node:stream";

export type ProxyTarget = {
	host: string;
	port: number;
	targetPath: string;
};

function parseUpstream(rawUrl: string | undefined, fallbackHost: string, fallbackPort: number): { host: string; port: number } | null {
	const trimmed = rawUrl?.trim();
	if (!trimmed) return { host: fallbackHost, port: fallbackPort };
	try {
		const normalized = trimmed.replace(/^ws:/i, "http:").replace(/^wss:/i, "https:");
		const parsed = new URL(normalized);
		return {
			host: parsed.hostname,
			port: parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80,
		};
	} catch {
		return { host: fallbackHost, port: fallbackPort };
	}
}

/** Resolves same-origin proxy targets for Collabora Online (/browser, /hosting, /cool) and LiveKit (/livekit). */
export function resolveServiceProxyTarget(pathname: string, search = ""): ProxyTarget | null {
	if (
		pathname === "/hosting/discovery" ||
		pathname === "/hosting/capabilities" ||
		pathname.startsWith("/browser/") ||
		pathname.startsWith("/hosting/") ||
		pathname.startsWith("/cool/") ||
		pathname === "/cool"
	) {
		const upstream = parseUpstream(process.env.COLLABORA_URL, "open-workspace-collabora", 9980);
		if (!upstream) return null;
		return { host: upstream.host, port: upstream.port, targetPath: `${pathname}${search}` };
	}

	if (pathname === "/livekit" || pathname.startsWith("/livekit/")) {
		const upstream = parseUpstream(process.env.LIVEKIT_INTERNAL_URL ?? process.env.LIVEKIT_URL, "open-workspace-livekit", 7880);
		if (!upstream) return null;
		const stripped = pathname.slice("/livekit".length) || "/";
		return { host: upstream.host, port: upstream.port, targetPath: `${stripped}${search}` };
	}

	return null;
}

export function proxyHttpRequest(req: IncomingMessage, res: ServerResponse, target: ProxyTarget): void {
	const headers = { ...req.headers };
	headers["x-forwarded-host"] = req.headers.host ?? "";
	headers["x-forwarded-proto"] = (req.headers["x-forwarded-proto"] as string) || "https";

	const upstreamReq = httpRequest(
		{
			hostname: target.host,
			port: target.port,
			path: target.targetPath,
			method: req.method,
			headers,
		},
		(upstreamRes) => {
			res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
			upstreamRes.pipe(res, { end: true });
		},
	);

	upstreamReq.on("error", (err) => {
		if (!res.headersSent) {
			res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
			res.end(`Upstream service unavailable (${target.host}:${target.port}): ${err.message}`);
		} else {
			res.end();
		}
	});

	req.pipe(upstreamReq, { end: true });
}

export function proxyWebSocketUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer, target: ProxyTarget): void {
	const upstreamSocket = netConnect(target.port, target.host, () => {
		const lines: string[] = [`${req.method ?? "GET"} ${target.targetPath} HTTP/1.1`];
		const rawHeaders = req.rawHeaders;
		for (let i = 0; i < rawHeaders.length; i += 2) {
			const name = rawHeaders[i];
			const value = rawHeaders[i + 1];
			if (!name || value === undefined) continue;
			lines.push(`${name}: ${value}`);
		}
		lines.push("", "");
		upstreamSocket.write(lines.join("\r\n"));
		if (head.length > 0) upstreamSocket.write(head);
		upstreamSocket.pipe(clientSocket);
		clientSocket.pipe(upstreamSocket);
	});

	const cleanup = () => {
		if (!upstreamSocket.destroyed) upstreamSocket.destroy();
		if (!clientSocket.destroyed) clientSocket.destroy();
	};
	upstreamSocket.on("error", cleanup);
	clientSocket.on("error", cleanup);
}
