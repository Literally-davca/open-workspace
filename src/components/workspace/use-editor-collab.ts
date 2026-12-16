"use client";

import { useCallback, useEffect, useRef } from "react";
import { CollabDocClient, type CollabClientMessage } from "@/lib/editor/collab-client";
import type { CollabOp } from "@/lib/editor/collab-ops";
import { makeVersionToken } from "@/lib/editor/save-session";
import {
	useCollabPresence,
	type CollabCursor,
	type CollabPeer,
} from "@/components/workspace/use-collab-presence";

export type EditorCollabSession = {
	setOnline: (online: boolean) => void;
	adoptBaseToken: (token: string | null) => void;
};

export type EditorCollabOptions = {
	enabled: boolean;
	canWrite: boolean;
	session: EditorCollabSession;
	/** Current serialized document state, or null before load completes. */
	getState: () => string | null;
	/** File revision the loaded state is based on. */
	getBaseRevision: () => number | null;
	/** Apply a remote/resynced document state to the editor UI. */
	applyRemoteDoc: (doc: string, op: CollabOp | null) => void;
	/**
	 * A peer saved a state this editor does not fully include (external
	 * writer, or save seq ahead of us): old behaviour — reload when clean,
	 * warn when dirty.
	 */
	onExternalSave: (peer: CollabPeer) => void;
	/**
	 * Local pending edits could not be merged with the room (room was
	 * recreated while we were offline, or a snapshot op was rejected).
	 * Local work is kept; the editor surfaces the conflict flow.
	 */
	onDiverged: () => void;
};

/**
 * Wires CollabDocClient (OT state machine) to the collab hub transport and
 * the save session: room seeding/adoption on join, catch-up sync + op
 * resend on reconnect, base-revision adoption when a peer saves a state we
 * already include, and online/offline signalling for the save queue.
 */
export function useEditorCollab(fileId: string, options: EditorCollabOptions) {
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const sendCollabRef = useRef<(message: CollabClientMessage) => boolean>(() => false);

	const clientRef = useRef<CollabDocClient | null>(null);
	if (!clientRef.current) {
		clientRef.current = new CollabDocClient({
			send: (message) => sendCollabRef.current(message),
			onRemoteDoc: (doc, op) => optionsRef.current.applyRemoteDoc(doc, op),
			onGap: () => clientRef.current?.requestSync(),
		});
	}
	const client = clientRef.current;

	const presence = useCollabPresence(fileId, {
		enabled: options.enabled,
		onConnectionChange: (online) => {
			client.setConnected(online);
			if (!online) optionsRef.current.session.setOnline(false);
			else if (typeof navigator === "undefined" || navigator.onLine) {
				optionsRef.current.session.setOnline(true);
			}
		},
		onWelcome: (welcome) => {
			const opts = optionsRef.current;
			if (!client.isInitialized) {
				if (welcome.hasState && welcome.state !== null) {
					client.init(welcome.state, welcome.seq, welcome.epoch);
					if (welcome.state !== opts.getState()) opts.applyRemoteDoc(welcome.state, null);
				} else {
					const state = opts.getState();
					if (state !== null) {
						client.init(state, welcome.seq, welcome.epoch);
						if (opts.canWrite) presenceRef.current.sendInit(state, opts.getBaseRevision());
					}
				}
				return;
			}
			if (!welcome.reconnected) return;
			if (welcome.epoch !== null && welcome.epoch === client.currentEpoch) {
				// Same room: fetch ops missed while away, then resend ours
				// (hub dedupes by opId if the original ack was lost).
				client.requestSync();
				client.resendOutstanding();
				return;
			}
			// Room was recreated (everyone left / hub restarted).
			if (!client.hasPending) {
				if (welcome.hasState && welcome.state !== null) {
					client.init(welcome.state, welcome.seq, welcome.epoch);
					if (welcome.state !== opts.getState()) opts.applyRemoteDoc(welcome.state, null);
				} else {
					const state = opts.getState();
					if (state !== null) {
						client.init(state, welcome.seq, welcome.epoch);
						if (opts.canWrite) presenceRef.current.sendInit(state, opts.getBaseRevision());
					}
				}
			} else if (!welcome.hasState) {
				// First back with offline edits: seed the new room with the
				// local document (edits included); the save queue persists it.
				const state = client.document;
				if (state !== null) {
					client.init(state, welcome.seq, welcome.epoch);
					if (opts.canWrite) presenceRef.current.sendInit(state, opts.getBaseRevision());
				}
			} else {
				// A peer seeded the new room and we hold unmerged offline
				// edits: keep local work, surface the conflict flow.
				opts.onDiverged();
			}
		},
		onOp: (seq, op) => {
			client.receiveRemote(seq, op);
		},
		onAck: (seq, opId) => client.receiveAck(seq, opId),
		onSyncOps: (entries) => {
			client.receiveSyncOps(entries);
			client.resendOutstanding();
		},
		onState: (state, seq, _baseRevision, epoch) => {
			const opts = optionsRef.current;
			if (!client.isInitialized) {
				client.init(state, seq, epoch);
				if (state !== opts.getState()) opts.applyRemoteDoc(state, null);
				return;
			}
			if (client.hasPending && state !== client.document) {
				// Resync state after a rejected op: do not clobber local work.
				opts.onDiverged();
				return;
			}
			client.init(state, seq, epoch);
			if (state !== opts.getState()) opts.applyRemoteDoc(state, null);
		},
		onStateAck: (seq, epoch) => {
			if (client.document !== null && !client.hasPending && client.currentSeq !== seq) {
				client.init(client.document, seq, epoch);
			}
		},
		onOpRejected: () => {
			// Hub follows with a state resync; onState decides adopt vs diverge.
		},
		onRemoteSaved: (peer, _updatedAt, revision, seq) => {
			const opts = optionsRef.current;
			if (revision !== null && seq !== null && client.isInitialized && seq <= client.currentSeq) {
				// Saved state is already part of our document: adopt its
				// revision as the save base instead of reloading/conflicting.
				opts.session.adoptBaseToken(makeVersionToken(revision));
				return;
			}
			opts.onExternalSave(peer);
		},
	});
	const presenceRef = useRef(presence);
	presenceRef.current = presence;
	sendCollabRef.current = presence.sendCollab;

	// Browser online/offline: drive the save queue even when the collab
	// socket is not connected (polling-fallback deployments).
	useEffect(() => {
		const onOnline = () => optionsRef.current.session.setOnline(true);
		const onOffline = () => optionsRef.current.session.setOnline(false);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);
		if (!navigator.onLine) optionsRef.current.session.setOnline(false);
		return () => {
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
		};
	}, []);

	/** Record a local edit for co-editing (op omitted = text splice diff). */
	const localEdit = useCallback(
		(nextDoc: string, op?: CollabOp | null) => {
			client.localEdit(nextDoc, op);
		},
		[client],
	);

	const sendCursor = useCallback(
		(cursor: CollabCursor) => presenceRef.current.sendCursor(cursor),
		[],
	);

	/** Broadcast a successful save with the room seq it corresponds to. */
	const notifySaved = useCallback(
		(revision: number | null) => {
			presenceRef.current.notifySaved(new Date().toISOString(), revision, client.currentSeq);
		},
		[client],
	);

	/** Re-seed after a reload (external save): resets the room via the hub. */
	const reseed = useCallback(
		(state: string, baseRevision: number | null) => {
			if (!client.isInitialized) return;
			client.init(state, client.currentSeq, client.currentEpoch);
			if (optionsRef.current.canWrite) presenceRef.current.sendInit(state, baseRevision);
		},
		[client],
	);

	/** Seed the room when the editor finished loading after the welcome. */
	const seedIfNeeded = useCallback(
		(state: string, baseRevision: number | null) => {
			if (client.isInitialized) return;
			client.init(state, 0, null);
			if (optionsRef.current.canWrite) presenceRef.current.sendInit(state, baseRevision);
		},
		[client],
	);

	return { presence, client, localEdit, sendCursor, notifySaved, reseed, seedIfNeeded };
}
