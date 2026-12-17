import crypto from "node:crypto";

type VersionDb = Pick<D1Database, "prepare">;

export type DriveVersionDto = {
	id: string;
	itemId: string;
	sha256: string;
	shortHash: string;
	objectKey: string;
	size: number;
	contentType: string;
	message: string;
	createdBy: string;
	createdAt: number;
};

export function computeBlobHash(data: Uint8Array | string): string {
	return crypto.createHash("sha256").update(data).digest("hex");
}

export function blobStorageKey(sha256: string): string {
	return `drive-blobs/${sha256.slice(0, 2)}/${sha256}`;
}

export async function ensureDriveVersionsTable(db: VersionDb): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_versions (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				sha256 TEXT NOT NULL,
				object_key TEXT NOT NULL,
				size INTEGER NOT NULL DEFAULT 0,
				content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
				message TEXT NOT NULL DEFAULT 'Saved version',
				created_by TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
}

export async function recordDriveVersion(
	db: VersionDb,
	bucket: R2Bucket,
	input: {
		itemId: string;
		bytes: Uint8Array;
		contentType: string;
		createdBy: string;
		message?: string;
		/**
		 * Autosave coalescing: when the latest version is a plain save by the
		 * same user younger than this window, update it in place instead of
		 * inserting another row (editors autosave every couple of seconds,
		 * which otherwise floods the history with near-identical versions).
		 */
		coalesceWindowMs?: number;
	},
): Promise<DriveVersionDto> {
	await ensureDriveVersionsTable(db);
	const sha256 = computeBlobHash(input.bytes);
	const objectKey = blobStorageKey(sha256);

	// Skip duplicate consecutive snapshot if the latest version already has the same SHA-256 hash.
	const latest = await db
		.prepare(
			`SELECT id, item_id, sha256, object_key, size, content_type, message, created_by, created_at
			 FROM ep_drive_versions
			 WHERE item_id = ?
			 ORDER BY created_at DESC
			 LIMIT 1`,
		)
		.bind(input.itemId)
		.first<{
			id: string;
			item_id: string;
			sha256: string;
			object_key: string;
			size: number;
			content_type: string;
			message: string;
			created_by: string;
			created_at: number;
		}>();

	if (latest && latest.sha256 === sha256) {
		return {
			id: latest.id,
			itemId: latest.item_id,
			sha256: latest.sha256,
			shortHash: latest.sha256.slice(0, 7),
			objectKey: latest.object_key,
			size: Number(latest.size),
			contentType: latest.content_type,
			message: latest.message,
			createdBy: latest.created_by,
			createdAt: Number(latest.created_at),
		};
	}

	const now = Date.now();
	const message = input.message?.trim() || "Saved version";
	const isPlainSave = (value: string) => value === "Saved version" || value.startsWith("Renamed & saved");
	if (
		latest &&
		input.coalesceWindowMs &&
		input.coalesceWindowMs > 0 &&
		latest.created_by === input.createdBy &&
		isPlainSave(latest.message) &&
		isPlainSave(message) &&
		now - Number(latest.created_at) < input.coalesceWindowMs
	) {
		const head = await bucket.head(objectKey).catch(() => null);
		if (!head) {
			await bucket.put(objectKey, input.bytes, { httpMetadata: { contentType: input.contentType } });
		}
		await db
			.prepare(
				`UPDATE ep_drive_versions
				 SET sha256 = ?, object_key = ?, size = ?, content_type = ?, message = ?, created_at = ?
				 WHERE id = ?`,
			)
			.bind(sha256, objectKey, input.bytes.byteLength, input.contentType, message, now, latest.id)
			.run();
		return {
			id: latest.id,
			itemId: latest.item_id,
			sha256,
			shortHash: sha256.slice(0, 7),
			objectKey,
			size: input.bytes.byteLength,
			contentType: input.contentType,
			message,
			createdBy: input.createdBy,
			createdAt: now,
		};
	}

	// Content-addressed blob storage: write only if not already stored.
	const head = await bucket.head(objectKey).catch(() => null);
	if (!head) {
		await bucket.put(objectKey, input.bytes, { httpMetadata: { contentType: input.contentType } });
	}

	const id = `ver_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

	await db
		.prepare(
			`INSERT INTO ep_drive_versions (id, item_id, sha256, object_key, size, content_type, message, created_by, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(id, input.itemId, sha256, objectKey, input.bytes.byteLength, input.contentType, message, input.createdBy, now)
		.run();

	return {
		id,
		itemId: input.itemId,
		sha256,
		shortHash: sha256.slice(0, 7),
		objectKey,
		size: input.bytes.byteLength,
		contentType: input.contentType,
		message,
		createdBy: input.createdBy,
		createdAt: now,
	};
}

export async function listDriveVersions(db: VersionDb, itemId: string): Promise<DriveVersionDto[]> {
	await ensureDriveVersionsTable(db);
	const { results } = await db
		.prepare(
			`SELECT id, item_id, sha256, object_key, size, content_type, message, created_by, created_at
			 FROM ep_drive_versions
			 WHERE item_id = ?
			 ORDER BY created_at DESC
			 LIMIT 50`,
		)
		.bind(itemId)
		.all<{
			id: string;
			item_id: string;
			sha256: string;
			object_key: string;
			size: number;
			content_type: string;
			message: string;
			created_by: string;
			created_at: number;
		}>();

	return (results ?? []).map((r) => ({
		id: r.id,
		itemId: r.item_id,
		sha256: r.sha256,
		shortHash: r.sha256.slice(0, 7),
		objectKey: r.object_key,
		size: Number(r.size),
		contentType: r.content_type,
		message: r.message,
		createdBy: r.created_by,
		createdAt: Number(r.created_at),
	}));
}
