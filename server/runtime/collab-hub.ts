import type { WebSocket } from "ws";
// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { applyCollabOp, transformCollabPair, validateCollabOp, type CollabOp } from "../../src/lib/editor/collab-ops.ts";

export type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
	/** False for view-only shares: they receive presence/sync but cannot inject it. */
	canWrite: boolean;
	joinedAt: number;
	/** Last cursor/selection payload this peer broadcast, if any. */
	cursor?: unknown;
};

type CollabClient = {
	ws: WebSocket;
	peer: CollabPeer;
	isAlive: boolean;
	/** Message-rate window (flood guard). */
	windowStart: number;
	windowCount: number;
};

type HistoryEntry = {
	seq: number;
	op: CollabOp;
	opId: string;
	clientKey: string;
};

type CollabRoom = {
	id: string;
	/** Monotonic op sequence (also the legacy craft `revision`). */
	revision: number;
	/** Distinguishes a recreated room (all peers left) from a reconnect. */
	epoch: string;
	clients: Set<CollabClient>;
	/** Current co-edited document state, once a writer initialized it. */
	docState: string | null;
	/** drive_items.revision docState was loaded/saved at, when known. */
	baseRevision: number | null;
	history: HistoryEntry[];
	/** (clientKey:opId) -> seq, so a resent op after reconnect is not sequenced twice. */
	seenOps: Map<string, number>;
};

const PEER_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#ea580c"];

/** Ops retained per room for transform + reconnect catch-up. */
const MAX_HISTORY_OPS = 1_000;
const MAX_STATE_CHARS = 8 * 1024 * 1024;

function pickColor(userId: string): string {
	let hash = 0;
	for (let i = 0; i < userId.length; i += 1) {
		hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
	}
	return PEER_COLORS[hash % PEER_COLORS.length]!;
}

/** Parses `/api/collab/<roomId>` and validates roomId characters. */
export function parseCollabRoomPath(pathname: string): string | null {
	if (!pathname.startsWith("/api/collab/")) return null;
	const raw = decodeURIComponent(pathname.slice("/api/collab/".length)).trim();
	if (!raw || raw.length < 2 || raw.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(raw)) {
		return null;
	}
	return raw;
}

/**
 * Lightweight, zero-idle-RAM WebSocket collaboration hub for Craft WASM &
 * Office editors. Broadcasts live presence and cursor/selection state, and
 * sequences native-editor document ops (collab-ops.ts) into one total order
 * per room: an incoming op is transformed against every op sequenced since
 * the sender's baseSeq, applied to the room state, acked to the sender and
 * broadcast to the other peers. Rooms live only while peers are connected;
 * the persisted file (autosave PUT with revision check) stays the durable
 * copy, so a hub restart degrades to reload + conflict handling, not loss.
 */
const MAX_MESSAGES_PER_SECOND = 120;
const MAX_CURSOR_BYTES = 16 * 1024;

type CollabMessage = {
	type?: string;
	payload?: unknown;
	updatedAt?: string;
	revision?: number;
	seq?: number;
	state?: string;
	baseRevision?: number;
	baseSeq?: number;
	sinceSeq?: number;
	opId?: string;
	clientKey?: string;
	op?: unknown;
};

export class CollabHub {
	private rooms = new Map<string, CollabRoom>();
	private seq = 0;
	private heartbeat: ReturnType<typeof setInterval> | null = null;

	attach(
		roomId: string,
		ws: WebSocket,
		user: { id: string; name: string; email: string },
		options: { canWrite?: boolean } = {},
	): void {
		this.ensureHeartbeat();
		let room = this.rooms.get(roomId);
		if (!room) {
			room = {
				id: roomId,
				revision: 0,
				epoch: `e_${++this.seq}_${Date.now().toString(36)}`,
				clients: new Set(),
				docState: null,
				baseRevision: null,
				history: [],
				seenOps: new Map(),
			};
			this.rooms.set(roomId, room);
		}

		const clientId = `c_${++this.seq}_${Date.now().toString(36)}`;
		const client: CollabClient = {
			ws,
			isAlive: true,
			windowStart: Date.now(),
			windowCount: 0,
			peer: {
				clientId,
				userId: user.id,
				name: user.name || user.email,
				email: user.email,
				color: pickColor(user.id),
				canWrite: options.canWrite ?? true,
				joinedAt: Date.now(),
			},
		};
		ws.on("pong", () => {
			client.isAlive = true;
		});
		room.clients.add(client);

		this.sendJson(ws, {
			type: "welcome",
			roomId,
			self: client.peer,
			revision: room.revision,
			seq: room.revision,
			epoch: room.epoch,
			hasState: room.docState !== null,
			baseRevision: room.baseRevision,
			// Late joiners adopt the room state (includes peers' unsaved ops)
			// instead of the last saved file content.
			...(room.docState !== null ? { state: room.docState } : {}),
			peers: this.listPeers(room),
		});
		this.broadcastPresence(room);

		ws.on("message", (rawData) => {
			let msg: CollabMessage | null = null;
			try {
				const text = typeof rawData === "string" ? rawData : String(rawData);
				if (text.length > 8 * 1024 * 1024) return;
				msg = JSON.parse(text) as CollabMessage;
			} catch {
				return;
			}
			if (!msg || typeof msg.type !== "string") return;

			const nowMs = Date.now();
			if (nowMs - client.windowStart >= 1000) {
				client.windowStart = nowMs;
				client.windowCount = 0;
			}
			client.windowCount += 1;
			if (client.windowCount > MAX_MESSAGES_PER_SECOND) return;

			if (msg.type === "ping") {
				this.sendJson(ws, { type: "pong" });
				return;
			}

			if (msg.type === "init") {
				this.handleInit(room, client, msg);
				return;
			}

			if (msg.type === "op") {
				this.handleOp(room, client, msg);
				return;
			}

			if (msg.type === "sync") {
				this.handleSync(room, client, msg);
				return;
			}

			if (msg.type === "command" || msg.type === "snapshot") {
				if (!client.peer.canWrite) return;
				room.revision += 1;
				this.broadcastExcept(room, client, {
					type: "sync",
					kind: msg.type,
					roomId,
					revision: room.revision,
					from: client.peer,
					payload: msg.payload,
				});
				return;
			}

			if (msg.type === "cursor") {
				if (JSON.stringify(msg.payload ?? null).length > MAX_CURSOR_BYTES) return;
				client.peer.cursor = msg.payload;
				this.broadcastExcept(room, client, {
					type: "cursor",
					roomId,
					from: client.peer,
					payload: msg.payload,
				});
				return;
			}

			if (msg.type === "saved") {
				if (!client.peer.canWrite) return;
				// The saved content is the room state at this seq: remember which
				// file revision it corresponds to, so later joiners can tell an
				// external save (higher revision) from this room's own saves.
				if (typeof msg.revision === "number" && msg.seq === room.revision) {
					room.baseRevision = msg.revision;
				}
				this.broadcastExcept(room, client, {
					type: "saved",
					roomId,
					from: client.peer,
					updatedAt: msg.updatedAt ?? new Date().toISOString(),
					revision: typeof msg.revision === "number" ? msg.revision : null,
					seq: typeof msg.seq === "number" ? msg.seq : null,
				});
			}
		});

		let cleanedUp = false;
		const cleanup = () => {
			if (cleanedUp) return;
			cleanedUp = true;
			room.clients.delete(client);
			if (room.clients.size === 0) {
				this.rooms.delete(roomId);
			} else {
				this.broadcastPresence(room);
			}
		};

		ws.on("close", cleanup);
		ws.on("error", cleanup);
	}

	/**
	 * A writer offers the document state it loaded. First writer seeds the
	 * room; a writer whose file revision is newer than the room's base
	 * (external save via WOPI/WebDAV/Drive while the room was open) resets
	 * the room through a sequenced snapshot op; everyone else is handed the
	 * current room state to adopt.
	 */
	private handleInit(room: CollabRoom, client: CollabClient, msg: CollabMessage): void {
		if (!client.peer.canWrite) return;
		if (typeof msg.state !== "string" || msg.state.length > MAX_STATE_CHARS) return;
		const baseRevision = typeof msg.baseRevision === "number" ? msg.baseRevision : null;
		if (room.docState === null) {
			room.docState = msg.state;
			room.baseRevision = baseRevision;
			this.sendJson(client.ws, {
				type: "state-ack",
				roomId: room.id,
				epoch: room.epoch,
				seq: room.revision,
				baseRevision: room.baseRevision,
			});
			this.broadcastExcept(room, client, {
				type: "state",
				roomId: room.id,
				epoch: room.epoch,
				seq: room.revision,
				baseRevision: room.baseRevision,
				state: room.docState,
			});
			return;
		}
		if (baseRevision !== null && room.baseRevision !== null && baseRevision > room.baseRevision) {
			const op: CollabOp = { kind: "snapshot", state: msg.state };
			room.docState = msg.state;
			room.baseRevision = baseRevision;
			room.revision += 1;
			this.pushHistory(room, { seq: room.revision, op, opId: "", clientKey: "" });
			this.sendJson(client.ws, {
				type: "state-ack",
				roomId: room.id,
				epoch: room.epoch,
				seq: room.revision,
				baseRevision: room.baseRevision,
			});
			this.broadcastExcept(room, client, {
				type: "op",
				roomId: room.id,
				seq: room.revision,
				op,
				from: client.peer,
			});
			return;
		}
		this.sendState(room, client);
	}

	private handleOp(room: CollabRoom, client: CollabClient, msg: CollabMessage): void {
		if (!client.peer.canWrite) return;
		const op = validateCollabOp(msg.op);
		const opId = typeof msg.opId === "string" ? msg.opId.slice(0, 128) : "";
		const clientKey = typeof msg.clientKey === "string" ? msg.clientKey.slice(0, 128) : "";
		const baseSeq = typeof msg.baseSeq === "number" ? msg.baseSeq : -1;
		if (!op || !opId || !clientKey || baseSeq < 0) return;

		const seenSeq = room.seenOps.get(`${clientKey}:${opId}`);
		if (seenSeq !== undefined) {
			this.sendJson(client.ws, { type: "op-ack", roomId: room.id, seq: seenSeq, opId, duplicate: true });
			return;
		}
		if (room.docState === null) {
			this.sendJson(client.ws, { type: "op-rejected", roomId: room.id, opId, reason: "no-state" });
			return;
		}
		const oldestBase = room.revision - room.history.length;
		if (baseSeq > room.revision || baseSeq < oldestBase) {
			this.sendJson(client.ws, { type: "op-rejected", roomId: room.id, opId, reason: "stale-base" });
			this.sendState(room, client);
			return;
		}
		if (op.kind === "snapshot" && baseSeq !== room.revision) {
			// A snapshot cannot merge with ops sequenced since its base; reject
			// instead of dropping peer work, sender resyncs from room state.
			this.sendJson(client.ws, { type: "op-rejected", roomId: room.id, opId, reason: "stale-snapshot" });
			this.sendState(room, client);
			return;
		}

		let transformed = op;
		for (const entry of room.history) {
			if (entry.seq <= baseSeq) continue;
			[transformed] = transformCollabPair(transformed, entry.op);
		}
		let nextState: string;
		try {
			nextState = applyCollabOp(room.docState, transformed);
		} catch {
			this.sendJson(client.ws, { type: "op-rejected", roomId: room.id, opId, reason: "invalid-op" });
			this.sendState(room, client);
			return;
		}
		room.docState = nextState;
		room.revision += 1;
		this.pushHistory(room, { seq: room.revision, op: transformed, opId, clientKey });
		room.seenOps.set(`${clientKey}:${opId}`, room.revision);
		this.sendJson(client.ws, { type: "op-ack", roomId: room.id, seq: room.revision, opId });
		this.broadcastExcept(room, client, {
			type: "op",
			roomId: room.id,
			seq: room.revision,
			op: transformed,
			opId,
			clientKey,
			from: client.peer,
		});
	}

	private handleSync(room: CollabRoom, client: CollabClient, msg: CollabMessage): void {
		const sinceSeq = typeof msg.sinceSeq === "number" ? msg.sinceSeq : -1;
		const oldestBase = room.revision - room.history.length;
		if (sinceSeq < oldestBase || sinceSeq > room.revision || room.docState === null) {
			if (room.docState !== null) this.sendState(room, client);
			return;
		}
		this.sendJson(client.ws, {
			type: "sync-ops",
			roomId: room.id,
			epoch: room.epoch,
			seq: room.revision,
			ops: room.history
				.filter((entry) => entry.seq > sinceSeq)
				.map((entry) => ({ seq: entry.seq, op: entry.op, opId: entry.opId, clientKey: entry.clientKey })),
		});
	}

	private pushHistory(room: CollabRoom, entry: HistoryEntry): void {
		room.history.push(entry);
		while (room.history.length > MAX_HISTORY_OPS) {
			const pruned = room.history.shift()!;
			if (pruned.opId) room.seenOps.delete(`${pruned.clientKey}:${pruned.opId}`);
		}
	}

	private sendState(room: CollabRoom, client: CollabClient): void {
		this.sendJson(client.ws, {
			type: "state",
			roomId: room.id,
			epoch: room.epoch,
			seq: room.revision,
			baseRevision: room.baseRevision,
			state: room.docState,
		});
	}

	/** Terminate sockets that stopped answering pings so presence stays truthful. */
	private ensureHeartbeat(): void {
		if (this.heartbeat) return;
		this.heartbeat = setInterval(() => {
			if (this.rooms.size === 0) {
				if (this.heartbeat) clearInterval(this.heartbeat);
				this.heartbeat = null;
				return;
			}
			for (const room of this.rooms.values()) {
				for (const client of room.clients) {
					if (!client.isAlive) {
						client.ws.terminate();
						continue;
					}
					client.isAlive = false;
					try {
						client.ws.ping();
					} catch {
						client.ws.terminate();
					}
				}
			}
		}, 30_000);
		this.heartbeat.unref?.();
	}

	getRoomCount(): number {
		return this.rooms.size;
	}

	getPeerCount(roomId: string): number {
		return this.rooms.get(roomId)?.clients.size ?? 0;
	}

	private listPeers(room: CollabRoom): CollabPeer[] {
		return Array.from(room.clients).map((c) => c.peer);
	}

	private broadcastPresence(room: CollabRoom): void {
		const payload = JSON.stringify({
			type: "presence",
			roomId: room.id,
			revision: room.revision,
			peers: this.listPeers(room),
		});
		for (const c of room.clients) {
			if (c.ws.readyState === 1) c.ws.send(payload);
		}
	}

	private broadcastExcept(room: CollabRoom, sender: CollabClient, data: unknown): void {
		const payload = JSON.stringify(data);
		for (const c of room.clients) {
			if (c !== sender && c.ws.readyState === 1) c.ws.send(payload);
		}
	}

	private sendJson(ws: WebSocket, data: unknown): void {
		if (ws.readyState === 1) ws.send(JSON.stringify(data));
	}
}
