"use client";

/**
 * Shared remote-cursor helpers for Sheets/Slides (peer collection, colour
 * sanitising, name chips). Kept apart from remote-cursors.tsx, whose Docs
 * decoration plugin imports TipTap/ProseMirror: Sheets and Slides importing
 * the helpers from there pulled the whole ProseMirror stack (~250 kB min)
 * into their initial chunks for a name chip.
 */

import type { CollabCursor, CollabPeer } from "@/components/workspace/use-collab-presence";

export type RemotePeerCursor = {
	clientId: string;
	name: string;
	/** Sanitised #rrggbb colour. */
	color: string;
	cursor: CollabCursor;
};

const FALLBACK_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#ea580c"];

/** Peer colours come from the hub palette, but never trust the wire. */
export function sanitizePeerColor(color: string | undefined, seed = ""): string {
	if (color && /^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
	let hash = 0;
	for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
	return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]!;
}

export function peerDisplayName(peer: Pick<CollabPeer, "name" | "email">): string {
	return peer.name?.trim() || peer.email?.trim() || "…";
}

/**
 * Merge the two cursor sources (last payload stored on the peer in
 * welcome/presence frames, and live `cursor` frames) into one list of
 * other peers, optionally restricted to one editor kind. Peers whose
 * payload has no kind are kept: older clients only sent a label/position.
 */
export function collectRemoteCursors(
	peers: CollabPeer[],
	cursors: Record<string, { peer: CollabPeer; cursor: CollabCursor }>,
	selfId: string | null,
	kind?: CollabCursor["kind"],
): RemotePeerCursor[] {
	const byClient = new Map<string, RemotePeerCursor>();
	const add = (peer: CollabPeer, cursor: CollabCursor | null | undefined) => {
		if (!peer || peer.clientId === selfId || !cursor) return;
		if (kind && cursor.kind && cursor.kind !== kind) return;
		byClient.set(peer.clientId, {
			clientId: peer.clientId,
			name: peerDisplayName(peer),
			color: sanitizePeerColor(peer.color, peer.clientId),
			cursor,
		});
	};
	for (const peer of peers) add(peer, peer.cursor);
	for (const entry of Object.values(cursors)) add(entry.peer, entry.cursor);
	return [...byClient.values()];
}

/** Small coloured name chip used on slides and as a sheets fallback. */
export function RemotePeerChip({ name, color, detail }: { name: string; color: string; detail?: string }) {
	return (
		<span
			className="pointer-events-none inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold text-white shadow"
			style={{ backgroundColor: color }}
			title={detail ? `${name} · ${detail}` : name}
		>
			<span className="truncate">{name}</span>
			{detail ? <span className="shrink-0 font-normal opacity-85">{detail}</span> : null}
		</span>
	);
}
