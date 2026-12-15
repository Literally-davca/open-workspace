import { decryptDriveBytes, hasEncryptedDriveMagic } from "@/lib/drive/encryption";
import { driveObjectKey } from "@/lib/drive/utils";
import { MAX_SCAN_BYTES, scanAndRecord } from "./service";

/**
 * Batch rescan of existing Drive files (admin-triggered). EPENC1-encrypted files are
 * decrypted in memory only for the scan — plaintext is never written back or logged;
 * the server already holds the encryption key, so this does not widen the trust
 * boundary, but it is why rescan is an explicit admin action, not a background job.
 * A "block" action during rescan quarantines instead of deleting: deleting existing
 * user files from a batch job would be destructive and surprising.
 *
 * One batch at a time per process: rescans decrypt and buffer whole files, so
 * overlapping batches (double-click, two admins) would multiply memory and
 * duplicate scan records. A concurrent call throws and the route answers 409.
 * The admin UI pages through batches with offsets, so the lock is only held
 * for a single batch, never for the whole walk.
 */
let rescanRunning = false;

export class RescanInProgressError extends Error {
	constructor() {
		super("A Drive rescan is already running; wait for it to finish.");
		this.name = "RescanInProgressError";
	}
}

export async function rescanDriveBatch(env: CloudflareEnv, offset: number, limit = 50): Promise<{
	scanned: number; malicious: number; suspicious: number; errors: number; nextOffset: number | null;
}> {
	if (rescanRunning) throw new RescanInProgressError();
	rescanRunning = true;
	try {
		const batch = Math.min(Math.max(limit, 1), 100);
		// Filter oversize files in SQL so they are never buffered just to be
		// recorded as skipped (size is the plaintext size; EPENC1 overhead is
		// 34 bytes, well inside the margin checked again below).
		const { results } = await env.DB.prepare(
			`SELECT id, owner_id, name, r2_key, size, content_type FROM drive_items
			 WHERE kind = 'file' AND upload_id IS NULL AND trashed_at IS NULL AND size <= ?
			 ORDER BY id LIMIT ? OFFSET ?`,
		).bind(MAX_SCAN_BYTES, batch + 1, Math.max(offset, 0)).all<{
			id: string; owner_id: string; name: string; r2_key: string | null; size: number; content_type: string;
		}>();
		const rows = results ?? [];
		const page = rows.slice(0, batch);
		let malicious = 0;
		let suspicious = 0;
		let errors = 0;
		for (const row of page) {
			// Per-file isolation: one undecryptable or unreadable object must not
			// abort the batch (and with it every later file in the walk).
			try {
				const object = await env.BUCKET.get(row.r2_key ?? driveObjectKey(row.owner_id, row.id));
				if (!object) continue;
				if (object.size > MAX_SCAN_BYTES + 1024) continue;
				const raw = new Uint8Array(await object.arrayBuffer());
				const plain = hasEncryptedDriveMagic(raw) ? decryptDriveBytes(raw, env) : raw;
				const record = await scanAndRecord(env, {
					source: "drive-rescan", sourceId: row.id, ownerId: row.owner_id,
					filename: row.name, contentType: row.content_type, bytes: plain,
				});
				if (record.verdict === "malicious") {
					malicious += 1;
					if (record.actionTaken === "block") {
						await env.DB.prepare(`UPDATE ep_scan_results SET action_taken = 'quarantine', quarantine_state = 'quarantined' WHERE id = ?`)
							.bind(record.id).run().catch(() => undefined);
					}
				} else if (record.verdict === "suspicious") suspicious += 1;
			} catch {
				errors += 1;
			}
		}
		return {
			scanned: page.length,
			malicious,
			suspicious,
			errors,
			nextOffset: rows.length > batch ? Math.max(offset, 0) + batch : null,
		};
	} finally {
		rescanRunning = false;
	}
}
