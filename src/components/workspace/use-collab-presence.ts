"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth/client";

export type CollabPeer = {
	clientId: string;
	userId: string;
	name: string;
	email: string;
	color: string;
	canWrite: boolean;
};

type PresenceMessage = {
	type?: string;
	peers?: CollabPeer[];
	self?: CollabPeer;
	from?: CollabPeer;
	updatedAt?: string;
};

/**
 * Live presence for a Drive file over the collab hub (`/api/collab/file:<id>`,
 * the same room Craft Studio uses, so native and WASM editors see each
 * other). Reconnects with backoff; a dead hub degrades to "offline" and the
 * editor keeps working — presence is advisory, the save-time version check
 * is what actually prevents overwrites.
 */
export function useCollabPresence(
	fileId: string,
	options: {
		enabled: boolean;
		/** A peer saved the file; `updatedAt` is their save timestamp. */
		onRemoteSaved?: (peer: CollabPeer, updatedAt: string | null) => void;
	},
) {
	const [peers, setPeers] = useState<CollabPeer[]>([]);
	const [selfId, setSelfId] = useState<string | null>(null);
	const [online, setOnline] = useState(false);
	const wsRef = useRef<WebSocket | null>(null);
	const onRemoteSavedRef = useRef(options.onRemoteSaved);
	onRemoteSavedRef.current = options.onRemoteSaved;

	useEffect(() => {
		if (!options.enabled || typeof window === "undefined") return;
		let disposed = false;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let pingTimer: ReturnType<typeof setInterval> | null = null;
		let attempt = 0;

		const connect = () => {
			if (disposed) return;
			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const ws = new WebSocket(`${proto}//${window.location.host}/api/collab/${encodeURIComponent(`file:${fileId}`)}`);
			wsRef.current = ws;

			ws.onopen = () => {
				attempt = 0;
				setOnline(true);
				pingTimer = setInterval(() => {
					if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
				}, 25_000);
			};
			ws.onmessage = (event) => {
				try {
					const msg = JSON.parse(String(event.data)) as PresenceMessage;
					if ((msg.type === "welcome" || msg.type === "presence") && Array.isArray(msg.peers)) {
						setPeers(msg.peers);
						if (msg.self) setSelfId(msg.self.clientId);
					} else if (msg.type === "saved" && msg.from) {
						onRemoteSavedRef.current?.(msg.from, msg.updatedAt ?? null);
					}
				} catch {
					// ignore malformed frame
				}
			};
			const onDown = () => {
				setOnline(false);
				setPeers([]);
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
			wsRef.current?.close();
			wsRef.current = null;
		};
	}, [fileId, options.enabled]);

	/** Tell peers we saved, so clean editors can reload and dirty ones warn. */
	const notifySaved = useCallback((updatedAt: string) => {
		if (wsRef.current?.readyState === WebSocket.OPEN) {
			wsRef.current.send(JSON.stringify({ type: "saved", updatedAt }));
		}
	}, []);

	return { peers, selfId, online, notifySaved };
}

/**
 * Polling fallback for deployments without the collab WebSocket (or while
 * it reconnects): every 15 s compare the server's updatedAt with the token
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
			const baseUpdatedAt = (optionsRef.current.getBaseToken() ?? "").split("|")[0];
			if (!baseUpdatedAt || disposed) return;
			try {
				const res = await authFetch(`/api/workspace/files/${encodeURIComponent(fileId)}?meta=1`, {
					redirectOnUnauthorized: false,
				});
				if (!res.ok || disposed) return;
				const data = (await res.json()) as { file?: { updatedAt?: string } };
				if (data.file?.updatedAt && data.file.updatedAt !== baseUpdatedAt) {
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
