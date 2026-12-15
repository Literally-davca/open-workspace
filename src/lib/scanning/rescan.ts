import { decryptDriveBytes, hasEncryptedDriveMagic } from "@/lib/drive/encryption";
import { driveObjectKey } from "@/lib/drive/utils";
import { scanAndRecord } from "./service";

/**
 * Batch rescan of existing Drive files (admin-triggered). EPENC1-encrypted files are
 * decrypted in memory only for the scan — plaintext is never written back or logged;
 * the server already holds the encryption key, so this does not widen the trust
 * boundary, but it is why rescan is an explicit admin action, not a background job.
 * A "block" action during rescan quarantines instead of deleting: deleting existing
 * user files from a batch job would be destructive and surprising.
 */
export async function rescanDriveBatch(env: CloudflareEnv, offset: number, limit = 50): Promise<{
	scanned: number; malicious: number; suspicious: number; nextOffset: number | null;
}> {
	const batch = Math.min(Math.max(limit, 1), 100);
	const { results } = await env.DB.prepare(
		`SELECT id, owner_id, name, r2_key, size, content_type FROM drive_items
		 WHERE kind = 'file' AND upload_id IS NULL AND trashed_at IS NULL
		 ORDER BY id LIMIT ? OFFSET ?`,
	).bind(batch + 1, Math.max(offset, 0)).all<{
		id: string; owner_id: string; name: string; r2_key: string | null; size: number; content_type: string;
	}>();
	const rows = results ?? [];
	const page = rows.slice(0, batch);
	let malicious = 0;
	let suspicious = 0;
	for (const row of page) {
		const object = await env.BUCKET.get(row.r2_key ?? driveObjectKey(row.owner_id, row.id)).catch(() => null);
		if (!object) continue;
		const raw = new Uint8Array(await object.arrayBuffer());
		const plain = hasEncryptedDriveMagic(raw) ? decryptDriveBytes(raw, env) : raw;
		const record = await scanAndRecord(env, {
			source: "drive-rescan", sourceId: row.id, ownerId: row.owner_id,
			filename: row.name, contentType: row.content_type, bytes: plain,
		}).catch(() => null);
		if (!record) continue;
		if (record.verdict === "malicious") {
			malicious += 1;
			if (record.actionTaken === "block") {
				await env.DB.prepare(`UPDATE ep_scan_results SET action_taken = 'quarantine', quarantine_state = 'quarantined' WHERE id = ?`)
					.bind(record.id).run().catch(() => undefined);
			}
		} else if (record.verdict === "suspicious") suspicious += 1;
	}
	return {
		scanned: page.length,
		malicious,
		suspicious,
		nextOffset: rows.length > batch ? Math.max(offset, 0) + batch : null,
	};
}
