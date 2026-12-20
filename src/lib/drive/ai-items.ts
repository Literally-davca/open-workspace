import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { driveFileText } from "@/lib/agent/drive-file-text";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { isQuarantined } from "@/lib/scanning/store";
import { driveObjectKey } from "./utils";
import type { AiOrganizeItem } from "./ai-organize";
import type { DriveRole, DriveRow } from "./types";

type Db = ReturnType<typeof getDb>;

const MAX_TEXT_FILE_BYTES = 8 * 1024 * 1024;

export type LoadedAiItem = { row: DriveRow; role: DriveRole; item: AiOrganizeItem };

/**
 * Loads exactly the items the user selected — never a folder expansion,
 * never "recent files". Items the user cannot open, trashed items and
 * quarantined files are reported in `skippedIds` and their content is
 * never read. Text snippets are best-effort: unreadable files still take
 * part by name/type.
 */
export async function loadSelectedAiItems(
	env: CloudflareEnv,
	db: Db,
	userId: string,
	ids: string[],
	textChars: number,
): Promise<{ loaded: LoadedAiItem[]; skippedIds: string[] }> {
	const uniqueIds = [...new Set(ids)];
	const rows: DriveRow[] = [];
	for (let index = 0; index < uniqueIds.length; index += 50) {
		rows.push(...await db.select().from(driveItems).where(inArray(driveItems.id, uniqueIds.slice(index, index + 50))));
	}
	const byId = new Map(rows.map((row) => [row.id, row]));
	const loaded: LoadedAiItem[] = [];
	const skippedIds: string[] = [];
	for (const id of uniqueIds) {
		const row = byId.get(id);
		if (!row || row.uploadId) {
			skippedIds.push(id);
			continue;
		}
		const role = await getDriveRole(db, userId, row);
		if (!role) {
			skippedIds.push(id);
			continue;
		}
		let text = "";
		if (row.kind === "file" && row.size <= MAX_TEXT_FILE_BYTES && !await isQuarantined(env, row.id)) {
			try {
				const object = await env.BUCKET.get(row.r2Key ?? driveObjectKey(row.ownerId, row.id));
				if (object) {
					const bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
					text = (await driveFileText(row.name, row.contentType, bytes, textChars))?.text ?? "";
				}
			} catch {
				text = "";
			}
		}
		const parent = row.parentId ? await getDriveItem(db, row.parentId).catch(() => null) : null;
		loaded.push({
			row,
			role,
			item: {
				id: row.id,
				name: row.name,
				kind: row.kind === "folder" ? "folder" : "file",
				contentType: row.contentType ?? "",
				size: row.size,
				parentName: parent && parent.ownerId === row.ownerId ? parent.name : null,
				text: text.slice(0, textChars),
			},
		});
	}
	return { loaded, skippedIds };
}
