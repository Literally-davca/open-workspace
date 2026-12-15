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

export async function clamAvPing(config: ClamAvConfig): Promise<{ ok: boolean; version?: string; error?: string }> {
	try {
		const pong = await clamdCommand({ ...config, timeoutMs: Math.min(config.timeoutMs, 5_000) }, "PING");
		if (!pong.includes("PONG")) return { ok: false, error: pong.trim().slice(0, 200) };
		const version = await clamdCommand({ ...config, timeoutMs: Math.min(config.timeoutMs, 5_000) }, "VERSION").catch(() => "");
		return { ok: true, version: version.trim().slice(0, 120) || undefined };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : "clamd unreachable" };
	}
}

export async function clamAvScan(config: ClamAvConfig, bytes: Uint8Array): Promise<ClamAvResult> {
	try {
		return parseClamAvReply(await clamdCommand(config, "INSTREAM", bytes));
	} catch (error) {
		return { status: "unavailable", error: error instanceof Error ? error.message : "clamd unreachable" };
	}
}
