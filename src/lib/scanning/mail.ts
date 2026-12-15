import { getScanSettings } from "./store";
import { scanAndRecord } from "./service";
import type { ScanSource } from "./types";

type StoredLike = { id: string; filename: string; type: string; r2Key: string };
type ContentLike = { content?: ArrayBuffer | Uint8Array };

/**
 * Scans stored mail attachments whose bytes are at hand. A "block" verdict deletes the
 * attachment row and object (the message itself stays, with the scan record as evidence);
 * quarantine is enforced at download time. Returns filenames that were blocked.
 * Failures never break mail delivery — they are logged and the attachment stays flagged
 * by the existing risk heuristics at download.
 */
export async function scanMailAttachments(
	env: CloudflareEnv,
	input: { source: Extract<ScanSource, "mail-inbound" | "mail-outbound">; ownerId: string | null; stored: StoredLike[]; contents: ContentLike[] },
): Promise<string[]> {
	const blocked: string[] = [];
	try {
		const settings = await getScanSettings(env);
		if (settings.level === "off") return blocked;
		// Outbound scanning is a thorough-level feature; inbound runs at every level.
		if (input.source === "mail-outbound" && settings.level !== "thorough") return blocked;
		for (const [index, attachment] of input.stored.entries()) {
			const content = input.contents[index]?.content;
			if (!content) continue;
			const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
			const record = await scanAndRecord(env, {
				source: input.source,
				sourceId: attachment.id,
				ownerId: input.ownerId,
				filename: attachment.filename,
				contentType: attachment.type,
				bytes,
			}).catch((error) => { console.error(`Attachment scan failed for ${attachment.id}`, error); return null; });
			if (record?.actionTaken === "block") {
				blocked.push(attachment.filename);
				await env.BUCKET.delete(attachment.r2Key).catch(() => undefined);
				await env.DB.prepare(`DELETE FROM message_attachments WHERE id = ?`).bind(attachment.id).run().catch(() => undefined);
			}
		}
	} catch (error) {
		console.error("Attachment scanning failed", error);
	}
	return blocked;
}
