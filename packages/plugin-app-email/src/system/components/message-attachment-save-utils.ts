import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";

export type SaveAllSummary = { saved: number; failed: number };

/** Counts per-attachment outcomes for the "save all" result line. */
export function summarizeSaveResults(results: boolean[]): SaveAllSummary {
	const saved = results.filter(Boolean).length;
	return { saved, failed: results.length - saved };
}

/**
 * Saves one attachment into the user's Drive root. The endpoint is idempotent
 * (an already-saved attachment returns its existing item), so a repeat click
 * or a save-all over partly saved files never duplicates anything.
 */
export async function saveAttachmentToDrive(messageId: string, attachmentId: string): Promise<string | null> {
	const response = await authFetch(`/api/messages/${messageId}/attachments/${attachmentId}/save-to-drive`, { method: "POST" });
	if (!response.ok) throw new Error(`Save to Drive failed (${response.status})`);
	const data = (await response.json().catch(() => ({}))) as { item?: { id?: string } };
	return data.item?.id ?? null;
}

/** Native editor route for an Office attachment, or null when it is not editable here. */
export function officeEditorPath(filename: string, itemId: string): string | null {
	const ext = filename.toLowerCase().split(".").pop() ?? "";
	if (["docx", "doc", "odt", "rtf"].includes(ext)) return `/docs/${itemId}`;
	if (["xlsx", "xls", "ods", "csv"].includes(ext)) return `/sheets/${itemId}`;
	if (["pptx", "ppt", "odp"].includes(ext)) return `/slides/${itemId}`;
	return null;
}

/**
 * Saves every attachment, one after another so Drive quota and encryption
 * checks see each file land before the next. One failure (for example a
 * quarantined file) does not stop the rest.
 */
export async function saveAllAttachmentsToDrive(
	messageId: string,
	attachmentIds: string[],
	onProgress?: (done: number, total: number) => void,
): Promise<SaveAllSummary> {
	const results: boolean[] = [];
	for (const attachmentId of attachmentIds) {
		try {
			await saveAttachmentToDrive(messageId, attachmentId);
			results.push(true);
		} catch {
			results.push(false);
		}
		onProgress?.(results.length, attachmentIds.length);
	}
	return summarizeSaveResults(results);
}
