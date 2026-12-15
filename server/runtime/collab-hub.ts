import type { WebSocket } from "ws";

export type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
	joinedAt: number;
};

type CollabClient = {
	ws: WebSocket;
	peer: CollabPeer;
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
export class CollabHub {
	private rooms = new Map<string, CollabRoom>();
	private seq = 0;

	attach(roomId: string, ws: WebSocket, user: { id: string; name: string; email: string }): void {
		let room = this.rooms.get(roomId);
		if (!room) {
			room = { id: roomId, revision: 0, clients: new Set() };
			this.rooms.set(roomId, room);
		}

		const clientId = `c_${++this.seq}_${Date.now().toString(36)}`;
		const client: CollabClient = {
			ws,
			peer: {
				clientId,
				userId: user.id,
				name: user.name || user.email,
				email: user.email,
				color: pickColor(user.id),
				joinedAt: Date.now(),
			},
		};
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

			if (msg.type === "ping") {
				this.sendJson(ws, { type: "pong" });
				return;
			}

			if (msg.type === "command" || msg.type === "snapshot") {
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
				this.broadcastExcept(room, client, {
					type: "cursor",
					roomId,
					from: client.peer,
					payload: msg.payload,
				});
				return;
			}

			if (msg.type === "saved") {
				this.broadcastExcept(room, client, {
					type: "saved",
					roomId,
					from: client.peer,
					updatedAt: msg.updatedAt ?? new Date().toISOString(),
				});
			}
		});

		const cleanup = () => {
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
