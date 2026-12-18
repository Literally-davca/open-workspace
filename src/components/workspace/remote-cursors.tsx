"use client";

/**
 * Visual remote cursors for realtime co-editing.
 *
 * Presence/cursor payloads already flow through the collab hub
 * (use-collab-presence), but until now they were only shown in the header
 * avatar tooltip — a peer's caret was invisible in the document itself.
 * This module turns those payloads into in-place rendering:
 *
 * - Docs: a TipTap/ProseMirror decoration plugin drawing a coloured caret
 *   with a name flag plus a translucent selection highlight per peer.
 * - Sheets/Slides: shared helpers (peer collection, colour sanitising,
 *   name chips); the editors place them on the cell / slide / shape.
 */

import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { RemotePeerCursor } from "@/components/workspace/remote-peer-cursors";

export {
	collectRemoteCursors,
	peerDisplayName,
	RemotePeerChip,
	sanitizePeerColor,
	type RemotePeerCursor,
} from "@/components/workspace/remote-peer-cursors";

// ---------------------------------------------------------------------------
// Docs: caret + selection decorations
// ---------------------------------------------------------------------------

type DocCursorState = { cursors: RemotePeerCursor[] };

const remoteCursorPluginKey = new PluginKey<DocCursorState>("ep-remote-cursors");

function caretDom(peer: RemotePeerCursor): HTMLElement {
	const root = document.createElement("span");
	root.className = "ep-remote-caret";
	root.setAttribute("aria-hidden", "true");
	root.style.setProperty("--ep-peer-color", peer.color);
	const flag = document.createElement("span");
	flag.className = "ep-remote-caret-flag";
	// textContent, never innerHTML: the name is peer-controlled.
	flag.textContent = peer.name;
	const bar = document.createElement("span");
	bar.className = "ep-remote-caret-bar";
	root.appendChild(flag);
	root.appendChild(bar);
	return root;
}

function clampPos(pos: number, size: number): number {
	// Keep the caret inside the outermost block: position 0 / size sit
	// outside the first/last paragraph and would render detached.
	return Math.min(Math.max(1, Math.round(pos)), Math.max(1, size - 1));
}

function docCursorDecorations(state: { doc: { content: { size: number } } }, cursors: RemotePeerCursor[]): Decoration[] {
	const size = state.doc.content.size;
	const decorations: Decoration[] = [];
	for (const peer of cursors) {
		const { from, to } = peer.cursor;
		if (typeof from !== "number" || !Number.isFinite(from)) continue;
		const head = clampPos(typeof to === "number" && Number.isFinite(to) ? to : from, size);
		const anchor = clampPos(from, size);
		const start = Math.min(anchor, head);
		const end = Math.max(anchor, head);
		if (end > start) {
			decorations.push(
				Decoration.inline(start, end, {
					class: "ep-remote-selection",
					style: `background:${peer.color}33;border-radius:2px`,
				}),
			);
		}
		decorations.push(
			Decoration.widget(head, () => caretDom(peer), {
				key: `ep-remote-caret-${peer.clientId}`,
				// Draw after the character before the caret, like a local caret.
				side: 1,
				ignoreSelection: true,
			}),
		);
	}
	return decorations;
}

/**
 * TipTap extension rendering peers' carets/selections. Driven by
 * setRemoteDocCursors(); positions are mapped through local transactions
 * so a caret tracks the text between cursor broadcasts.
 */
export const RemoteCursors = Extension.create({
	name: "epRemoteCursors",
	addProseMirrorPlugins() {
		return [
			new Plugin<DocCursorState>({
				key: remoteCursorPluginKey,
				state: {
					init: () => ({ cursors: [] }),
					apply(tr, value) {
						const meta = tr.getMeta(remoteCursorPluginKey) as DocCursorState | undefined;
						if (meta) return meta;
						if (!tr.docChanged || value.cursors.length === 0) return value;
						return {
							cursors: value.cursors.map((peer) => ({
								...peer,
								cursor: {
									...peer.cursor,
									from:
										typeof peer.cursor.from === "number"
											? tr.mapping.map(peer.cursor.from, -1)
											: peer.cursor.from,
									to:
										typeof peer.cursor.to === "number"
											? tr.mapping.map(peer.cursor.to, 1)
											: peer.cursor.to,
								},
							})),
						};
					},
				},
				props: {
					decorations(state) {
						const pluginState = remoteCursorPluginKey.getState(state);
						if (!pluginState || pluginState.cursors.length === 0) return null;
						const decorations = docCursorDecorations(state, pluginState.cursors);
						return decorations.length ? DecorationSet.create(state.doc, decorations) : null;
					},
				},
			}),
		];
	},
});

/** Push the current peer cursors into the Docs editor (no-op if destroyed). */
export function setRemoteDocCursors(editor: Editor | null | undefined, cursors: RemotePeerCursor[]) {
	if (!editor || editor.isDestroyed) return;
	try {
		editor.view.dispatch(
			editor.state.tr.setMeta(remoteCursorPluginKey, { cursors } satisfies DocCursorState),
		);
	} catch {
		// Editor view not mounted yet / being torn down; the next presence
		// update re-applies.
	}
}
