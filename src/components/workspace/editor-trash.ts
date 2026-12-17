"use client";

import { authFetch } from "@/lib/auth/client";

/** sessionStorage key carrying the "moved to trash" toast across navigation. */
export const EDITOR_FLASH_KEY = "ep:workspace-editor-flash";

export type EditorFlash = { text: string; fileId: string; at: number };

/**
 * Move the open editor file to the trash and navigate back to its hub,
 * where WorkspaceHub shows the toast (with Undo) from the flash payload.
 * No window.confirm: it could be silently dismissed/blocked, which made
 * the menu item look dead; Undo on the toast is the safety net instead.
 * `onTrashed` runs before navigating so the editor can drop its pending
 * autosave (otherwise beforeunload/pagehide would prompt or re-save the
 * trashed file). Returns false and calls `onError` when the PATCH fails,
 * staying in the editor so the failure is visible.
 */
export async function trashEditorFile(options: {
	fileId: string;
	backHref: string;
	toastText: string;
	onTrashed?: () => void;
	onError: () => void;
}): Promise<boolean> {
	const res = await authFetch(`/api/drive/items/${encodeURIComponent(options.fileId)}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ trashed: true }),
	}).catch(() => null);
	if (!res?.ok) {
		options.onError();
		return false;
	}
	options.onTrashed?.();
	try {
		const flash: EditorFlash = { text: options.toastText, fileId: options.fileId, at: Date.now() };
		sessionStorage.setItem(EDITOR_FLASH_KEY, JSON.stringify(flash));
	} catch {
		// Storage optional; navigation still happens, just without the toast.
	}
	window.location.href = options.backHref;
	return true;
}

/** Read-and-clear the flash toast, ignoring stale payloads. */
export function consumeEditorFlash(): EditorFlash | null {
	try {
		const raw = sessionStorage.getItem(EDITOR_FLASH_KEY);
		if (!raw) return null;
		sessionStorage.removeItem(EDITOR_FLASH_KEY);
		const parsed = JSON.parse(raw) as Partial<EditorFlash>;
		if (typeof parsed.text !== "string" || typeof parsed.fileId !== "string") return null;
		if (typeof parsed.at !== "number" || Date.now() - parsed.at > 60_000) return null;
		return { text: parsed.text, fileId: parsed.fileId, at: parsed.at };
	} catch {
		return null;
	}
}
