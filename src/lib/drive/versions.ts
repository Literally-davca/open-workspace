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
	/** User-given name ("Before the big rewrite"); named versions are never pruned automatically. */
	name: string | null;
	/** Explicit keep-forever flag; also exempts the version from automatic pruning. */
	keepForever: boolean;
	/** 1-based position from the oldest version; only set by listDriveVersions. */
	versionNumber?: number;
	createdBy: string;
	createdAt: number;
};

type VersionRow = {
	id: string;
	item_id: string;
	sha256: string;
	object_key: string;
	size: number;
	content_type: string;
	message: string;
	name?: string | null;
	keep_forever?: number | boolean | null;
	created_by: string;
	created_at: number;
};

const VERSION_COLUMNS = "id, item_id, sha256, object_key, size, content_type, message, name, keep_forever, created_by, created_at";

function toDto(row: VersionRow): DriveVersionDto {
	return {
		id: row.id,
		itemId: row.item_id,
		sha256: row.sha256,
		shortHash: row.sha256.slice(0, 7),
		objectKey: row.object_key,
		size: Number(row.size),
		contentType: row.content_type,
		message: row.message,
		name: row.name?.trim() ? row.name : null,
		keepForever: row.keep_forever === 1 || row.keep_forever === true,
		createdBy: row.created_by,
		createdAt: Number(row.created_at),
	};
}

export function computeBlobHash(data: Uint8Array | string): string {
	return crypto.createHash("sha256").update(data).digest("hex");
}

export function blobStorageKey(sha256: string): string {
	return `drive-blobs/${sha256.slice(0, 2)}/${sha256}`;
}

/** Default cap when neither the admin nor the owner set one. 0 means unlimited. */
export const DEFAULT_MAX_VERSIONS_PER_FILE = 100;
export const MAX_VERSIONS_PER_FILE_LIMIT = 1000;
export const MAX_VERSION_NAME_LENGTH = 120;

export type DriveVersionSettings = {
	/** Admin cap per file; 0 = unlimited. */
	adminMaxVersions: number;
	/** Admin age cap in days for unnamed versions; 0 = keep by count only. */
	adminMaxAgeDays: number;
	/** The owner's own cap; null = inherit the admin cap. Never raises the admin cap. */
	userMaxVersions: number | null;
	/** Effective cap after combining both; 0 = unlimited. */
	effectiveMaxVersions: number;
};

export function normalizeVersionLimit(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isInteger(value)) return null;
	if (value < 0 || value > MAX_VERSIONS_PER_FILE_LIMIT) return null;
	return value;
}

export function effectiveVersionLimit(adminMax: number, userMax: number | null): number {
	if (userMax === null) return adminMax;
	if (adminMax === 0) return userMax;
	return Math.min(adminMax, userMax);
}

const ensuredDbs = new WeakSet<object>();

export async function ensureDriveVersionsTable(db: VersionDb): Promise<void> {
	if (ensuredDbs.has(db as object)) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_versions (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				sha256 TEXT NOT NULL,
				object_key TEXT NOT NULL,
				size BIGINT NOT NULL DEFAULT 0,
				content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
				message TEXT NOT NULL DEFAULT 'Saved version',
				created_by TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	// Columns added after the table shipped; each ALTER is a no-op error once applied.
	for (const alter of [
		"ALTER TABLE ep_drive_versions ADD COLUMN name TEXT",
		"ALTER TABLE ep_drive_versions ADD COLUMN keep_forever INTEGER NOT NULL DEFAULT 0",
	]) {
		await db.prepare(alter).run().catch(() => undefined);
	}
	// A version of a >2 GiB file overflows a 32-bit INTEGER size on
	// PostgreSQL/MySQL (SQLite's INTEGER is 64-bit, which hid this), and
	// recording the version then fails after the file itself saved.
	// Widen tables created before the BIGINT DDL above; best-effort.
	// Both dialect spellings are tried and the foreign one errors out
	// (this module is imported directly by tests, so it stays alias-free).
	for (const ddl of [
		"ALTER TABLE ep_drive_versions ALTER COLUMN size TYPE BIGINT",
		"ALTER TABLE ep_drive_versions MODIFY size BIGINT NOT NULL DEFAULT 0",
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_version_settings (
				id VARCHAR(191) PRIMARY KEY,
				max_versions INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_VERSIONS_PER_FILE},
				max_age_days INTEGER NOT NULL DEFAULT 0,
				updated_by TEXT,
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_version_user_settings (
				user_id VARCHAR(191) PRIMARY KEY,
				max_versions INTEGER,
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
	ensuredDbs.add(db as object);
}

function settingNumber(value: unknown, fallback: number): number {
	const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
	return Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_VERSIONS_PER_FILE_LIMIT ? parsed : fallback;
}

/** Admin + owner limits for one file owner. Unreadable settings fall back to the default cap, never to unlimited. */
export async function getDriveVersionSettings(db: VersionDb, ownerId?: string | null): Promise<DriveVersionSettings> {
	await ensureDriveVersionsTable(db);
	let adminMaxVersions = DEFAULT_MAX_VERSIONS_PER_FILE;
	let adminMaxAgeDays = 0;
	try {
		const row = await db
			.prepare("SELECT max_versions, max_age_days FROM ep_drive_version_settings WHERE id = 'default' LIMIT 1")
			.first<{ max_versions?: unknown; max_age_days?: unknown }>();
		if (row && (row.max_versions !== undefined || row.max_age_days !== undefined)) {
			adminMaxVersions = settingNumber(row.max_versions, DEFAULT_MAX_VERSIONS_PER_FILE);
			adminMaxAgeDays = settingNumber(row.max_age_days, 0);
		}
	} catch {
		// Keep the default cap (fail closed) rather than treating history as unlimited.
	}
	let userMaxVersions: number | null = null;
	if (ownerId) {
		try {
			const row = await db
				.prepare("SELECT max_versions FROM ep_drive_version_user_settings WHERE user_id = ? LIMIT 1")
				.bind(ownerId)
				.first<{ max_versions?: unknown }>();
			if (row && row.max_versions !== null && row.max_versions !== undefined) {
				const parsed = settingNumber(row.max_versions, -1);
				userMaxVersions = parsed >= 0 ? parsed : null;
			}
		} catch {
			userMaxVersions = null;
		}
	}
	return {
		adminMaxVersions,
		adminMaxAgeDays,
		userMaxVersions,
		effectiveMaxVersions: effectiveVersionLimit(adminMaxVersions, userMaxVersions),
	};
}

export async function saveAdminDriveVersionSettings(
	db: VersionDb,
	input: { maxVersions: number; maxAgeDays: number; updatedBy: string },
): Promise<DriveVersionSettings> {
	await ensureDriveVersionsTable(db);
	const now = Date.now();
	const existing = await db
		.prepare("SELECT id FROM ep_drive_version_settings WHERE id = 'default' LIMIT 1")
		.first<{ id?: string }>()
		.catch(() => null);
	if (existing?.id) {
		await db
			.prepare("UPDATE ep_drive_version_settings SET max_versions = ?, max_age_days = ?, updated_by = ?, updated_at = ? WHERE id = 'default'")
			.bind(input.maxVersions, input.maxAgeDays, input.updatedBy, now)
			.run();
	} else {
		await db
			.prepare("INSERT INTO ep_drive_version_settings (id, max_versions, max_age_days, updated_by, updated_at) VALUES ('default', ?, ?, ?, ?)")
			.bind(input.maxVersions, input.maxAgeDays, input.updatedBy, now)
			.run();
	}
	return getDriveVersionSettings(db);
}

export async function saveUserDriveVersionSettings(
	db: VersionDb,
	userId: string,
	maxVersions: number | null,
): Promise<DriveVersionSettings> {
	await ensureDriveVersionsTable(db);
	const now = Date.now();
	const existing = await db
		.prepare("SELECT user_id FROM ep_drive_version_user_settings WHERE user_id = ? LIMIT 1")
		.bind(userId)
		.first<{ user_id?: string }>()
		.catch(() => null);
	if (existing?.user_id) {
		await db
			.prepare("UPDATE ep_drive_version_user_settings SET max_versions = ?, updated_at = ? WHERE user_id = ?")
			.bind(maxVersions, now, userId)
			.run();
	} else {
		await db
			.prepare("INSERT INTO ep_drive_version_user_settings (user_id, max_versions, updated_at) VALUES (?, ?, ?)")
			.bind(userId, maxVersions, now)
			.run();
	}
	return getDriveVersionSettings(db, userId);
}

/** Deletes a version row and its blob when no other version still references the same content. */
async function deleteVersionRow(db: VersionDb, bucket: R2Bucket, row: { id: string; object_key: string }): Promise<void> {
	await db.prepare("DELETE FROM ep_drive_versions WHERE id = ?").bind(row.id).run();
	const stillUsed = await db
		.prepare("SELECT id FROM ep_drive_versions WHERE object_key = ? LIMIT 1")
		.bind(row.object_key)
		.first<{ id?: string }>()
		.catch(() => null);
	if (!stillUsed?.id) await bucket.delete(row.object_key).catch(() => undefined);
}

/**
 * Enforces the count/age caps for one file. Named and keep-forever versions and
 * the newest version always survive; the oldest unnamed ones go first.
 * Returns how many versions were pruned.
 */
export async function pruneDriveVersions(
	db: VersionDb,
	bucket: R2Bucket,
	itemId: string,
	ownerId?: string | null,
): Promise<number> {
	await ensureDriveVersionsTable(db);
	const settings = await getDriveVersionSettings(db, ownerId);
	const { results } = await db
		.prepare(`SELECT ${VERSION_COLUMNS} FROM ep_drive_versions WHERE item_id = ? ORDER BY created_at DESC`)
		.bind(itemId)
		.all<VersionRow>();
	const rows = results ?? [];
	if (rows.length <= 1) return 0;
	const now = Date.now();
	const ageCutoff = settings.adminMaxAgeDays > 0 ? now - settings.adminMaxAgeDays * 86_400_000 : null;
	const doomed: VersionRow[] = [];
	// The cap counts ordinary versions; named/keep-forever ones sit on top of it
	// so labelling a version never evicts the rest of the history.
	let keptOrdinary = 0;
	rows.forEach((row, index) => {
		const dto = toDto(row);
		if (dto.keepForever || !!dto.name) return;
		// The newest ordinary version counts toward the cap; a named newest
		// version does not eat one of the ordinary slots.
		keptOrdinary += 1;
		if (index === 0) return;
		if (ageCutoff !== null && Number(row.created_at) < ageCutoff) {
			doomed.push(row);
			return;
		}
		if (settings.effectiveMaxVersions > 0 && keptOrdinary > settings.effectiveMaxVersions) doomed.push(row);
	});
	for (const row of doomed) await deleteVersionRow(db, bucket, row);
	return doomed.length;
}

/** True when the item lives under a shared drive's root folder (its id is the drive id). */
export async function isSharedDriveItem(db: VersionDb, itemId: string): Promise<boolean> {
	try {
		let current: string | null = itemId;
		for (let depth = 0; current && depth < 64; depth += 1) {
			if (current.startsWith("shd_")) {
				const drive = await db
					.prepare("SELECT id FROM ep_shared_drives WHERE id = ? LIMIT 1")
					.bind(current)
					.first<{ id?: string }>()
					.catch(() => null);
				return !!drive?.id;
			}
			const row = await db
				.prepare("SELECT parent_id FROM drive_items WHERE id = ? LIMIT 1")
				.bind(current)
				.first<{ parent_id?: string | null }>()
				.catch(() => null);
			current = row?.parent_id ?? null;
		}
	} catch {
		// Unknown ancestry prunes by the owner's cap, as before shared drives.
	}
	return false;
}

export async function recordDriveVersion(
	db: VersionDb,
	bucket: R2Bucket,
	input: {
		itemId: string;
		bytes: Uint8Array;
		contentType: string;
		createdBy: string;
		/**
		 * File owner, whose personal version limit applies. Defaults to
		 * createdBy; null means the admin cap only (shared-drive files, whose
		 * history must not shrink because the drive creator set a personal cap).
		 */
		ownerId?: string | null;
		message?: string;
		/** Name for this version; named versions survive automatic pruning. */
		name?: string | null;
		keepForever?: boolean;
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
	const name = input.name?.trim().slice(0, MAX_VERSION_NAME_LENGTH) || null;
	const keepForever = !!input.keepForever || !!name;

	// Skip duplicate consecutive snapshot if the latest version already has the same SHA-256 hash.
	const latest = await db
		.prepare(
			`SELECT ${VERSION_COLUMNS}
			 FROM ep_drive_versions
			 WHERE item_id = ?
			 ORDER BY created_at DESC
			 LIMIT 1`,
		)
		.bind(input.itemId)
		.first<VersionRow>();

	if (latest && latest.sha256 === sha256) {
		// Naming the current content when it is already the newest version just
		// labels that version instead of storing an identical copy.
		if ((name && latest.name !== name) || (keepForever && !toDto(latest).keepForever)) {
			await db
				.prepare("UPDATE ep_drive_versions SET name = ?, keep_forever = ? WHERE id = ?")
				.bind(name ?? latest.name ?? null, keepForever ? 1 : 0, latest.id)
				.run()
				.catch(() => undefined);
			return { ...toDto(latest), name: name ?? toDto(latest).name, keepForever };
		}
		return toDto(latest);
	}

	const now = Date.now();
	const message = input.message?.trim() || "Saved version";
	const isPlainSave = (value: string) => value === "Saved version" || value.startsWith("Renamed & saved");
	if (
		latest &&
		!name &&
		!toDto(latest).name &&
		!toDto(latest).keepForever &&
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
		// The replaced blob is orphaned unless another version references the
		// same content; without this every coalesced autosave leaks a blob.
		if (latest.object_key !== objectKey) {
			const stillUsed = await db
				.prepare("SELECT id FROM ep_drive_versions WHERE object_key = ? LIMIT 1")
				.bind(latest.object_key)
				.first<{ id?: string }>()
				.catch(() => null);
			if (!stillUsed?.id) await bucket.delete(latest.object_key).catch(() => undefined);
		}
		return {
			...toDto(latest),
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
			`INSERT INTO ep_drive_versions (id, item_id, sha256, object_key, size, content_type, message, created_by, created_at, name, keep_forever)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(id, input.itemId, sha256, objectKey, input.bytes.byteLength, input.contentType, message, input.createdBy, now, name, keepForever ? 1 : 0)
		.run();

	// Automatic history stays bounded; a pruning failure must not fail the save itself.
	// A shared-drive file always prunes by the admin cap alone, whichever write
	// path recorded it (upload, editor, WOPI, WebDAV, restore, import).
	const pruneOwnerId = input.ownerId === null || (await isSharedDriveItem(db, input.itemId))
		? null
		: input.ownerId ?? input.createdBy;
	await pruneDriveVersions(db, bucket, input.itemId, pruneOwnerId).catch(() => 0);

	return {
		id,
		itemId: input.itemId,
		sha256,
		shortHash: sha256.slice(0, 7),
		objectKey,
		size: input.bytes.byteLength,
		contentType: input.contentType,
		message,
		name,
		keepForever,
		createdBy: input.createdBy,
		createdAt: now,
	};
}

export async function listDriveVersions(db: VersionDb, itemId: string, limit = 200): Promise<DriveVersionDto[]> {
	await ensureDriveVersionsTable(db);
	const capped = Math.max(1, Math.min(Math.trunc(limit) || 200, MAX_VERSIONS_PER_FILE_LIMIT));
	const { results } = await db
		.prepare(
			`SELECT ${VERSION_COLUMNS}
			 FROM ep_drive_versions
			 WHERE item_id = ?
			 ORDER BY created_at DESC
			 LIMIT ${capped}`,
		)
		.bind(itemId)
		.all<VersionRow>();
	const rows = results ?? [];
	let total = rows.length;
	try {
		const counted = await db
			.prepare("SELECT COUNT(*) AS total FROM ep_drive_versions WHERE item_id = ?")
			.bind(itemId)
			.first<{ total?: unknown }>();
		const parsed = typeof counted?.total === "number" ? counted.total : Number(counted?.total);
		if (Number.isInteger(parsed) && parsed >= rows.length) total = parsed;
	} catch {
		// versionNumber then counts only the listed window.
	}
	return rows.map((row, index) => ({ ...toDto(row), versionNumber: total - index }));
}

export async function getDriveVersion(db: VersionDb, itemId: string, versionId: string): Promise<DriveVersionDto | null> {
	await ensureDriveVersionsTable(db);
	const row = await db
		.prepare(`SELECT ${VERSION_COLUMNS} FROM ep_drive_versions WHERE item_id = ? AND id = ? LIMIT 1`)
		.bind(itemId, versionId)
		.first<VersionRow>();
	return row ? toDto(row) : null;
}

/** Renames a version and/or toggles keep-forever. Clearing the name also clears the implicit protection. */
export async function updateDriveVersion(
	db: VersionDb,
	itemId: string,
	versionId: string,
	patch: { name?: string | null; keepForever?: boolean },
): Promise<DriveVersionDto | null> {
	const current = await getDriveVersion(db, itemId, versionId);
	if (!current) return null;
	const name = patch.name === undefined ? current.name : patch.name?.trim().slice(0, MAX_VERSION_NAME_LENGTH) || null;
	const keepForever = patch.keepForever === undefined ? current.keepForever && !!name : patch.keepForever || !!name;
	await db
		.prepare("UPDATE ep_drive_versions SET name = ?, keep_forever = ? WHERE item_id = ? AND id = ?")
		.bind(name, keepForever ? 1 : 0, itemId, versionId)
		.run();
	return { ...current, name, keepForever };
}

/** Deletes one version (the live file is untouched). Returns false when it does not exist. */
export async function deleteDriveVersion(
	db: VersionDb,
	bucket: R2Bucket,
	itemId: string,
	versionId: string,
): Promise<boolean> {
	const current = await getDriveVersion(db, itemId, versionId);
	if (!current) return false;
	await deleteVersionRow(db, bucket, { id: current.id, object_key: current.objectKey });
	return true;
}

/** Largest object an automatic snapshot will buffer; bigger files keep history from editor saves only. */
export const DRIVE_VERSION_SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Records the current stored object as a version, for write paths that do not
 * already hold the bytes (upload completion, copy, save-from-mail). Returns
 * null instead of buffering an oversized object. Best-effort by design:
 * callers catch, so a version failure never fails the write itself.
 */
export async function recordDriveVersionFromObject(
	db: VersionDb,
	bucket: R2Bucket,
	input: {
		itemId: string;
		objectKey: string;
		contentType: string;
		createdBy: string;
		ownerId?: string | null;
		message?: string;
	},
): Promise<DriveVersionDto | null> {
	const head = await bucket.head(input.objectKey).catch(() => null);
	if (!head || head.size > DRIVE_VERSION_SNAPSHOT_MAX_BYTES) return null;
	const object = await bucket.get(input.objectKey);
	if (!object) return null;
	return recordDriveVersion(db, bucket, {
		itemId: input.itemId,
		bytes: new Uint8Array(await object.arrayBuffer()),
		contentType: input.contentType,
		createdBy: input.createdBy,
		ownerId: input.ownerId,
		message: input.message,
	});
}
