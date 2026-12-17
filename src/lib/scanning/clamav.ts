/**
 * Minimal clamd client (INSTREAM over TCP) with no new dependency. clamd is a Node-runtime
 * sidecar (Compose profile "scanning"); on runtimes without raw TCP (Cloudflare Workers)
 * every call reports unavailable and the caller degrades to heuristics, visibly.
 */

export type ClamAvResult =
	| { status: "clean" }
	| { status: "infected"; signature: string }
	| { status: "unavailable"; error: string };

export type ClamAvConfig = { host: string; port: number; timeoutMs: number };

/** Parsed clamd VERSION reply, e.g. "ClamAV 1.5.1/27750/Tue Dec 16 09:24:03 2026". */
export type ClamAvVersion = { raw: string; engineVersion?: string; signatureVersion?: string; signatureDate?: string };

export function parseClamAvVersion(reply: string): ClamAvVersion {
	const raw = reply.replace(/\0+$/, "").trim().slice(0, 120);
	const match = raw.match(/^ClamAV\s+([^/\s]+)(?:\/(\d+))?(?:\/(.+))?$/);
	if (!match) return { raw };
	return { raw, engineVersion: match[1], signatureVersion: match[2], signatureDate: match[3]?.trim() || undefined };
}

/**
 * Operator hints for a failed clamd connection, keyed by the failure class.
 * Shown in Admin -> Scanning; the full Coolify checklist lives in docs/scanning.md.
 * Exported for tests.
 */
export function clamAvHints(error: string | undefined, configured = true): string[] {
	if (!configured) {
		return ["CLAMAV_HOST is not set on the app container, so no clamd address is known. In Compose it defaults to open-workspace-clamav; on Coolify check the app service environment variables and redeploy."];
	}
	const message = error ?? "";
	if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) {
		return [
			"The clamd hostname does not resolve: the open-workspace-clamav service is probably not running in this Compose stack at all. On Coolify, Compose profiles are not selected in the UI — set the environment variable COMPOSE_PROFILES=scanning on the resource and redeploy (a restart is not enough).",
			"Also check CLAMAV_HOST matches the Compose service name (open-workspace-clamav) and that both services are in the same resource/stack.",
		];
	}
	if (/ECONNREFUSED/i.test(message)) {
		return [
			"The host resolves but clamd refuses connections: the container exists on the network but clamd is not listening — it is still loading signatures (first start takes minutes), it exited, or it is crash-looping. Check the open-workspace-clamav container state and logs in Coolify.",
			"An \"exited\" container is most often OOM (exit code 137): clamd needs a 3 GiB container limit and enough free host RAM. Check the exit code and OOMKilled flag (docs/scanning.md, \"ClamAV on Coolify\").",
		];
	}
	if (/timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(message)) {
		return [
			"clamd did not answer in time: it may still be loading signatures after a (re)start, reloading after a freshclam update (scans pause during reload), or the host is out of RAM/CPU and swapping. Wait a few minutes and re-check; if it persists, read the container logs and host memory.",
		];
	}
	if (/Raw TCP is not available/i.test(message)) {
		return ["This runtime has no raw TCP (e.g. Cloudflare Workers), so ClamAV cannot be used here at all; scanning runs at heuristic level. Use the Docker/Node deployment for ClamAV."];
	}
	return [
		"Check that the open-workspace-clamav container is running (not \"exited\") in Coolify, read its logs and exit code, and verify COMPOSE_PROFILES=scanning is set on the resource. Step-by-step: docs/scanning.md, \"ClamAV on Coolify\".",
	];
}

/**
 * Last-known clamd health in this app process, for Admin -> Scanning diagnostics.
 * In-memory only: it resets when the app container restarts, which the UI says.
 */
export type ClamAvDiagnostics = {
	lastOkAt: number | null;
	lastError: { message: string; at: number } | null;
	lastVersion: ClamAvVersion | null;
};

const diagnostics: ClamAvDiagnostics = { lastOkAt: null, lastError: null, lastVersion: null };

export function clamAvDiagnostics(): ClamAvDiagnostics {
	return { lastOkAt: diagnostics.lastOkAt, lastError: diagnostics.lastError, lastVersion: diagnostics.lastVersion };
}

function recordOk(version?: ClamAvVersion) {
	diagnostics.lastOkAt = Date.now();
	if (version?.raw) diagnostics.lastVersion = version;
}

function recordError(message: string) {
	diagnostics.lastError = { message: message.slice(0, 300), at: Date.now() };
}

export function clamAvConfig(env: CloudflareEnv): ClamAvConfig | null {
	const host = env.CLAMAV_HOST?.trim();
	if (!host) return null;
	const port = Number(env.CLAMAV_PORT ?? 3310);
	return { host, port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : 3310, timeoutMs: 30_000 };
}

/** Parses a clamd INSTREAM/PING reply line. Exported for tests. */
export function parseClamAvReply(reply: string): ClamAvResult {
	const line = reply.replace(/\0+$/, "").trim();
	if (/:\s*OK$/.test(line) || line === "PONG") return { status: "clean" };
	const found = line.match(/:\s*(.+?)\s+FOUND$/);
	if (found) return { status: "infected", signature: found[1] };
	if (/ERROR/i.test(line)) return { status: "unavailable", error: line.slice(0, 200) };
	return { status: "unavailable", error: `Unexpected clamd reply: ${line.slice(0, 120)}` };
}

/** INSTREAM framing: 4-byte big-endian length + chunk, terminated by a zero length. Exported for tests. */
export function instreamChunks(bytes: Uint8Array, chunkSize = 64 * 1024): Uint8Array[] {
	const chunks: Uint8Array[] = [];
	for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
		const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
		const framed = new Uint8Array(4 + slice.byteLength);
		new DataView(framed.buffer).setUint32(0, slice.byteLength, false);
		framed.set(slice, 4);
		chunks.push(framed);
	}
	chunks.push(new Uint8Array(4));
	return chunks;
}

async function clamdCommand(config: ClamAvConfig, command: string, payload?: Uint8Array): Promise<string> {
	// Dynamic import keeps node:net out of edge/Worker bundles; failure means "unavailable", not a crash.
	const net = await import("node:net").catch(() => null);
	if (!net) throw new Error("Raw TCP is not available in this runtime");
	return await new Promise<string>((resolve, reject) => {
		const socket = net.createConnection({ host: config.host, port: config.port });
		const received: Buffer[] = [];
		const timer = setTimeout(() => { socket.destroy(); reject(new Error(`clamd timed out after ${config.timeoutMs} ms`)); }, config.timeoutMs);
		socket.on("error", (error) => { clearTimeout(timer); reject(error); });
		socket.on("data", (chunk: Buffer) => received.push(chunk));
		socket.on("end", () => { clearTimeout(timer); resolve(Buffer.concat(received).toString("utf8").replace(/\0+$/, "")); });
		socket.on("connect", () => {
			socket.write(`z${command}\0`);
			if (payload) for (const chunk of instreamChunks(payload)) socket.write(chunk);
		});
	});
}

export type ClamAvPing = {
	ok: boolean;
	/** Raw VERSION reply, kept for compatibility with older admin payloads. */
	version?: string;
	versionInfo?: ClamAvVersion;
	latencyMs?: number;
	checkedAt: number;
	error?: string;
};

export async function clamAvPing(config: ClamAvConfig): Promise<ClamAvPing> {
	const checkedAt = Date.now();
	try {
		const started = Date.now();
		const pong = await clamdCommand({ ...config, timeoutMs: Math.min(config.timeoutMs, 5_000) }, "PING");
		const latencyMs = Date.now() - started;
		if (!pong.includes("PONG")) {
			const error = pong.trim().slice(0, 200) || "clamd did not answer PING with PONG";
			recordError(error);
			return { ok: false, error, latencyMs, checkedAt };
		}
		const versionReply = await clamdCommand({ ...config, timeoutMs: Math.min(config.timeoutMs, 5_000) }, "VERSION").catch(() => "");
		const versionInfo = versionReply.trim() ? parseClamAvVersion(versionReply) : undefined;
		recordOk(versionInfo);
		return { ok: true, version: versionInfo?.raw, versionInfo, latencyMs, checkedAt };
	} catch (error) {
		const message = error instanceof Error ? error.message : "clamd unreachable";
		recordError(message);
		return { ok: false, error: message, checkedAt };
	}
}

export async function clamAvScan(config: ClamAvConfig, bytes: Uint8Array): Promise<ClamAvResult> {
	try {
		const result = parseClamAvReply(await clamdCommand(config, "INSTREAM", bytes));
		if (result.status === "unavailable") recordError(result.error);
		else recordOk();
		return result;
	} catch (error) {
		const message = error instanceof Error ? error.message : "clamd unreachable";
		recordError(message);
		return { status: "unavailable", error: message };
	}
}
