"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth/client";
import { parseRevisionToken } from "@/lib/editor/save-session";
import type { CollabOp } from "@/lib/editor/collab-ops";
import type { CollabClientMessage } from "@/lib/editor/collab-client";

export type CollabCursor = {
	/** Human label for the header tooltip, e.g. "B4", "Slide 3", "¶ 12". */
	label: string;
	kind?: "doc" | "sheet" | "slide";
	/** Docs: ProseMirror selection anchor/head. */
	from?: number;
	to?: number;
	/** Slides: active slide index. */
	index?: number;
	/** Slides: selected shape id on that slide, if any. */
	shapeId?: string | null;
	/** Sheets: worksheet id plus 0-based selected range (inclusive). */
	sheetId?: string;
	row?: number;
	col?: number;
	endRow?: number;
	endCol?: number;
};

export type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
	canWrite: boolean;
	cursor?: CollabCursor | null;
};

export type CollabWelcome = {
	epoch: string | null;
	seq: number;
	hasState: boolean;
	baseRevision: number | null;
	state: string | null;
	reconnected: boolean;
};

type PresenceMessage = {
	type?: string;
	peers?: CollabPeer[];
	self?: CollabPeer;
	from?: CollabPeer;
	updatedAt?: string;
	revision?: number | null;
	seq?: number;
	epoch?: string;
	hasState?: boolean;
	baseRevision?: number | null;
	state?: string | null;
	op?: CollabOp;
	opId?: string;
	reason?: string;
	ops?: { seq: number; op: CollabOp; opId?: string }[];
	payload?: CollabCursor;
};

export type CollabPresenceOptions = {
	enabled: boolean;
	/** A peer saved the file; revision/seq identify the saved room state. */
	onRemoteSaved?: (peer: CollabPeer, updatedAt: string | null, revision: number | null, seq: number | null) => void;
	/** Socket (re)connected and the hub welcomed us into the room. */
	onWelcome?: (welcome: CollabWelcome) => void;
	onConnectionChange?: (online: boolean) => void;
	/** Remote document op sequenced by the hub. */
	onOp?: (seq: number, op: CollabOp, from: CollabPeer | null) => void;
	onAck?: (seq: number, opId: string) => void;
	onSyncOps?: (entries: { seq: number; op: CollabOp; opId?: string }[]) => void;
	/** Room state to adopt (late join / resync after a rejected op). */
	onState?: (state: string, seq: number, baseRevision: number | null, epoch: string | null) => void;
	onStateAck?: (seq: number, epoch: string | null) => void;
	onOpRejected?: (opId: string, reason: string) => void;
	onCursor?: (peer: CollabPeer, cursor: CollabCursor) => void;
};

/**
 * Live presence + realtime co-editing transport for a Drive file over the
 * collab hub (`/api/collab/file:<id>`, the same room Craft Studio uses, so
 * native and WASM editors see each other). Reconnects with backoff; a dead
 * hub degrades to offline queueing in the editor — the save-time revision
 * check is what ultimately prevents overwrites.
 */
export function useCollabPresence(fileId: string, options: CollabPresenceOptions) {
	const [peers, setPeers] = useState<CollabPeer[]>([]);
	const [selfId, setSelfId] = useState<string | null>(null);
	const [online, setOnline] = useState(false);
	const [cursors, setCursors] = useState<Record<string, { peer: CollabPeer; cursor: CollabCursor }>>({});
	const wsRef = useRef<WebSocket | null>(null);
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const cursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingCursorRef = useRef<CollabCursor | null>(null);

	useEffect(() => {
		if (!options.enabled || typeof window === "undefined") return;
		let disposed = false;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let pingTimer: ReturnType<typeof setInterval> | null = null;
		let attempt = 0;
		let welcomedOnce = false;

		const connect = () => {
			if (disposed) return;
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(`${proto}//${window.location.host}/api/collab/${encodeURIComponent(`file:${fileId}`)}`);
			wsRef.current = ws;

			ws.onopen = () => {
				attempt = 0;
				setOnline(true);
				optionsRef.current.onConnectionChange?.(true);
				pingTimer = setInterval(() => {
					if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
				}, 25_000);
			};
			ws.onmessage = (event) => {
				try {
					const msg = JSON.parse(String(event.data)) as PresenceMessage;
					const handlers = optionsRef.current;
					if (msg.type === "welcome" && Array.isArray(msg.peers)) {
						setPeers(msg.peers);
						const peerIds = new Set(msg.peers.map((peer) => peer.clientId));
						setCursors((cur) => Object.fromEntries(Object.entries(cur).filter(([clientId]) => peerIds.has(clientId))));
						if (msg.self) setSelfId(msg.self.clientId);
						handlers.onWelcome?.({
							epoch: msg.epoch ?? null,
							seq: msg.seq ?? (msg as { revision?: number }).revision ?? 0,
							hasState: Boolean(msg.hasState),
							baseRevision: msg.baseRevision ?? null,
							state: typeof msg.state === "string" ? msg.state : null,
							reconnected: welcomedOnce,
						});
						welcomedOnce = true;
					} else if (msg.type === "presence" && Array.isArray(msg.peers)) {
						setPeers(msg.peers);
						const peerIds = new Set(msg.peers.map((peer) => peer.clientId));
						setCursors((cur) => Object.fromEntries(Object.entries(cur).filter(([clientId]) => peerIds.has(clientId))));
						if (msg.self) setSelfId(msg.self.clientId);
					} else if (msg.type === "saved" && msg.from) {
						handlers.onRemoteSaved?.(msg.from, msg.updatedAt ?? null, msg.revision ?? null, msg.seq ?? null);
					} else if (msg.type === "op" && typeof msg.seq === "number" && msg.op) {
						handlers.onOp?.(msg.seq, msg.op, msg.from ?? null);
					} else if (msg.type === "op-ack" && typeof msg.seq === "number" && msg.opId) {
						handlers.onAck?.(msg.seq, msg.opId);
					} else if (msg.type === "op-rejected" && msg.opId) {
						handlers.onOpRejected?.(msg.opId, msg.reason ?? "rejected");
					} else if (msg.type === "sync-ops" && Array.isArray(msg.ops)) {
						handlers.onSyncOps?.(msg.ops);
					} else if (msg.type === "state" && typeof msg.state === "string") {
						handlers.onState?.(msg.state, msg.seq ?? 0, msg.baseRevision ?? null, msg.epoch ?? null);
					} else if (msg.type === "state-ack") {
						handlers.onStateAck?.(msg.seq ?? 0, msg.epoch ?? null);
					} else if (msg.type === "cursor" && msg.from && msg.payload) {
						setCursors((cur) => ({ ...cur, [msg.from!.clientId]: { peer: msg.from!, cursor: msg.payload! } }));
						handlers.onCursor?.(msg.from, msg.payload);
					}
				} catch {
					// ignore malformed frame
				}
			};
			const onDown = () => {
				setOnline(false);
				setPeers([]);
				setCursors({});
				optionsRef.current.onConnectionChange?.(false);
				if (pingTimer) clearInterval(pingTimer);
				pingTimer = null;
				if (disposed) return;
				attempt += 1;
				const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
				reconnectTimer = setTimeout(connect, delay);
			};
			ws.onclose = onDown;
			ws.onerror = () => ws.close();
		};

		connect();
		return () => {
			disposed = true;
			if (reconnectTimer) clearTimeout(reconnectTimer);
			if (pingTimer) clearInterval(pingTimer);
			if (cursorTimerRef.current) clearTimeout(cursorTimerRef.current);
			wsRef.current?.close();
			wsRef.current = null;
		};
	}, [fileId, options.enabled]);

	const sendRaw = useCallback((message: Record<string, unknown>): boolean => {
		if (wsRef.current?.readyState !== WebSocket.OPEN) return false;
		wsRef.current.send(JSON.stringify(message));
		return true;
	}, []);

	/** Tell peers we saved, so clean editors can adopt the new base revision. */
	const notifySaved = useCallback(
		(updatedAt: string, revision?: number | null, seq?: number | null) => {
			sendRaw({ type: "saved", updatedAt, revision: revision ?? null, seq: seq ?? null });
		},
		[sendRaw],
	);

	/** Send a co-editing protocol message (op / sync) from CollabDocClient. */
	const sendCollab = useCallback(
		(message: CollabClientMessage): boolean => sendRaw(message as unknown as Record<string, unknown>),
		[sendRaw],
	);

	/** Offer the loaded document state to seed / reset the room. */
	const sendInit = useCallback(
		(state: string, baseRevision: number | null): boolean =>
			sendRaw({ type: "init", state, baseRevision }),
		[sendRaw],
	);

	/** Broadcast cursor/selection presence, throttled to ~7/s. */
	const sendCursor = useCallback(
		(cursor: CollabCursor) => {
			pendingCursorRef.current = cursor;
			if (cursorTimerRef.current) return;
			cursorTimerRef.current = setTimeout(() => {
				cursorTimerRef.current = null;
				if (pendingCursorRef.current) {
					sendRaw({ type: "cursor", payload: pendingCursorRef.current });
					pendingCursorRef.current = null;
				}
			}, 150);
		},
		[sendRaw],
	);

	return { peers, selfId, online, cursors, notifySaved, sendCollab, sendInit, sendCursor };
}

/**
 * Polling fallback for deployments without the collab WebSocket (or while
 * it reconnects): every 15 s compare the server's revision with the token
 * this editor loaded/last saved. Only fires while the editor is clean, so
 * a reload can never discard local unsaved changes; dirty editors rely on
 * the save-time 409 instead.
 */
export function useRemoteVersionPoll(
	fileId: string,
	options: {
		enabled: boolean;
		getBaseToken: () => string | null;
		onRemoteChange: () => void;
	},
) {
	const optionsRef = useRef(options);
	optionsRef.current = options;

	useEffect(() => {
		if (!options.enabled) return;
		let disposed = false;
		const check = async () => {
			const baseRevision = parseRevisionToken(optionsRef.current.getBaseToken());
			if (baseRevision === null || disposed) return;
			try {
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}?meta=1`, {
					redirectOnUnauthorized: false,
				});
				if (!res.ok || disposed) return;
				const data = (await res.json()) as { file?: { revision?: number } };
				if (typeof data.file?.revision === "number" && data.file.revision !== baseRevision) {
					optionsRef.current.onRemoteChange();
				}
			} catch {
				// offline: next tick retries
			}
		};
		const timer = setInterval(() => void check(), 15_000);
		return () => {
			disposed = true;
			clearInterval(timer);
		};
	}, [fileId, options.enabled]);
}
