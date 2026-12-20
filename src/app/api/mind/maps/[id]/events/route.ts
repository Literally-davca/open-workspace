import { getEnv } from "@/lib/cloudflare";
import {
	ensureMindTables,
	listMindOpsSince,
	listMindPresence,
	loadMindMap,
	requireMindUser,
} from "@/lib/mind/server";

type Params = { params: Promise<{ id: string }> };

const POLL_MS = 1_200;
const MAX_STREAM_MS = 5 * 60_000;

/**
 * Server-sent events for one map: sequenced ops + presence snapshots.
 * The stream polls the op log (the same source the catch-up endpoint
 * serves), so it works on every runtime without a broker; clients fall
 * back to polling GET .../ops when EventSource fails. Access is checked
 * before the stream opens and the stream self-terminates after a few
 * minutes so a revoked share/module does not keep receiving ops —
 * EventSource reconnects and re-runs the gate.
 */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const { id } = await params;
	const state = await loadMindMap(env, auth.user, id);
	if (!state) {
		return new Response(JSON.stringify({ error: "Mind map not found" }), {
			status: 404,
			headers: { "Content-Type": "application/json" },
		});
	}
	await ensureMindTables(env.DB);

	const sinceParam = Number(new URL(request.url).searchParams.get("since"));
	let cursor =
		Number.isFinite(sinceParam) && sinceParam >= 0 ? Math.floor(sinceParam) : state.seq;
	const encoder = new TextEncoder();
	let closed = false;

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: string, data: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
				} catch {
					closed = true;
				}
			};
			const startedAt = Date.now();
			let lastPresenceJson = "";
			let lastPingAt = 0;
			send("hello", { seq: state.seq });
			while (!closed && !request.signal.aborted && Date.now() - startedAt < MAX_STREAM_MS) {
				try {
					const row = await env.DB
						.prepare(`SELECT seq FROM ep_mind_maps WHERE file_id = ? LIMIT 1`)
						.bind(id)
						.first<{ seq: number }>();
					const currentSeq = row ? Number(row.seq) : cursor;
					if (currentSeq > cursor) {
						const ops = await listMindOpsSince(env, id, cursor, currentSeq);
						if (ops === null) {
							const fresh = await loadMindMap(env, auth.user, id);
							if (!fresh) break;
							send("resync", { doc: fresh.doc, seq: fresh.seq });
							cursor = fresh.seq;
						} else if (ops.length > 0) {
							send("ops", { ops, seq: currentSeq });
							cursor = ops[ops.length - 1]!.seq;
						}
					}
					const presence = await listMindPresence(env, id);
					const presenceJson = JSON.stringify(
						presence.map((p) => [p.userId, p.clientId, p.selectedNodeId]),
					);
					if (presenceJson !== lastPresenceJson) {
						lastPresenceJson = presenceJson;
						send("presence", { presence });
					}
					if (Date.now() - lastPingAt > 15_000) {
						lastPingAt = Date.now();
						if (!closed) {
							try {
								controller.enqueue(encoder.encode(`: ping\n\n`));
							} catch {
								closed = true;
							}
						}
					}
				} catch {
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, POLL_MS));
			}
			closed = true;
			try {
				controller.close();
			} catch {
				// already closed by the client
			}
		},
		cancel() {
			closed = true;
		},
	});

	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		},
	});
}
