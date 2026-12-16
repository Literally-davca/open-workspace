import type { WebSocket } from "ws";

export type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
	/** False for view-only shares: they receive presence/sync but cannot inject it. */
	canWrite: boolean;
	joinedAt: number;
};

type CollabClient = {
	ws: WebSocket;
	peer: CollabPeer;
	isAlive: boolean;
	/** Message-rate window (flood guard). */
	windowStart: number;
	windowCount: number;
};

type CollabRoom = {
	id: string;
	revision: number;
	clients: Set<CollabClient>;
};

const PEER_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#ea580c"];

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
 * Lightweight, zero-idle-RAM WebSocket collaboration hub for Craft WASM & Office editors.
 * Broadcasts live presence, cursor/activity state, and command/snapshot deltas between peers.
 */
const MAX_MESSAGES_PER_SECOND = 120;
const MAX_CURSOR_BYTES = 16 * 1024;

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
			room = { id: roomId, revision: 0, clients: new Set() };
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
			peers: this.listPeers(room),
		});
		this.broadcastPresence(room);

		ws.on("message", (rawData) => {
			let msg: { type?: string; payload?: unknown; updatedAt?: string } | null = null;
			try {
				const text = typeof rawData === "string" ? rawData : String(rawData);
				if (text.length > 8 * 1024 * 1024) return;
				msg = JSON.parse(text) as { type?: string; payload?: unknown; updatedAt?: string };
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
				this.broadcastExcept(room, client, {
					type: "saved",
					roomId,
					from: client.peer,
					updatedAt: msg.updatedAt ?? new Date().toISOString(),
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
