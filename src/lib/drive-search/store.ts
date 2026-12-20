/*
 * Drive full-text index persistence. Tables are created by migration
 * (0140 / pg+mysql 0064); `ensureDriveTextTables` mirrors the DDL with
 * CREATE TABLE IF NOT EXISTS like the other ep_* modules. Raw SQL with ?
 * placeholders runs on SQLite, PostgreSQL and MySQL through the D1-shaped
 * DB binding.
 *
 * One row per Drive file (not per user, unlike the opt-in RAG index): the
 * extracted text of a file is the same for everyone, and who may see a hit
 * is decided per query by the Drive role check in service.ts. Trashing
 * hides a file via that check; permanent deletion purges the row
 * (deleteDriveItems -> purgeDriveTextItems).
 */

import { schemaDialect } from "@/db/dialect";
import { normalizeDriveTextSettings, type DriveTextSettings } from "./core";

type Db = CloudflareEnv["DB"];

export type DriveTextRow = {
	item_id: string;
	owner_id: string;
	name: string;
	content_type: string;
	version_key: string;
	revision: number;
	size: number;
	status: string;
	source: string;
	text: string;
	text_norm: string;
	char_count: number;
	error: string | null;
	indexed_at: number | null;
	updated_at: number;
};

export async function ensureDriveTextTables(db: Db): Promise<void> {
	const text = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_drive_text_settings (
			id VARCHAR(32) PRIMARY KEY,
			enabled INTEGER NOT NULL DEFAULT 1,
			max_file_bytes BIGINT NOT NULL DEFAULT 16777216,
			max_text_chars INTEGER NOT NULL DEFAULT 600000,
			ocr_enabled INTEGER NOT NULL DEFAULT 1,
			sweep_batch INTEGER NOT NULL DEFAULT 25,
			updated_at BIGINT NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS ep_drive_text_index (
			item_id VARCHAR(191) PRIMARY KEY,
			owner_id VARCHAR(191) NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			content_type VARCHAR(255) NOT NULL DEFAULT '',
			version_key VARCHAR(191) NOT NULL DEFAULT '',
			revision INTEGER NOT NULL DEFAULT -1,
			size BIGINT NOT NULL DEFAULT -1,
			status VARCHAR(16) NOT NULL DEFAULT 'pending',
			source VARCHAR(64) NOT NULL DEFAULT '',
			text ${text} NOT NULL,
			text_norm ${text} NOT NULL,
			char_count INTEGER NOT NULL DEFAULT 0,
			error TEXT,
			indexed_at BIGINT,
			updated_at BIGINT NOT NULL DEFAULT 0
		)`,
	];
	for (const statement of statements) await db.prepare(statement).run();
	for (const statement of [
		`CREATE INDEX IF NOT EXISTS ep_drive_text_index_owner_idx ON ep_drive_text_index (owner_id, status)`,
		`CREATE INDEX IF NOT EXISTS ep_drive_text_index_status_idx ON ep_drive_text_index (status, updated_at)`,
	]) {
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error there is fine.
		await db.prepare(statement).run().catch(() => undefined);
	}
}

/** INSERT-or-update that spells the conflict clause per dialect. */
async function upsert(db: Db, table: string, columns: string[], values: unknown[], conflictColumns: string[]): Promise<void> {
	const placeholders = columns.map(() => "?").join(", ");
	const updates = columns.filter((column) => !conflictColumns.includes(column));
	const clause = schemaDialect() === "mysql"
		? `ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column} = VALUES(${column})`).join(", ")}`
		: `ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${updates.map((column) => `${column} = excluded.${column}`).join(", ")}`;
	await db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ${clause}`).bind(...values).run();
}

export async function getDriveTextSettings(db: Db): Promise<DriveTextSettings> {
	await ensureDriveTextTables(db);
	const row = await db.prepare(`SELECT * FROM ep_drive_text_settings WHERE id = 'default' LIMIT 1`).first<Record<string, unknown>>();
	if (!row) return normalizeDriveTextSettings(null);
	return normalizeDriveTextSettings({
		enabled: Boolean(Number(row.enabled)),
		maxFileBytes: Number(row.max_file_bytes),
		maxTextChars: Number(row.max_text_chars),
		ocrEnabled: Boolean(Number(row.ocr_enabled)),
		sweepBatch: Number(row.sweep_batch),
	});
}

export async function saveDriveTextSettings(db: Db, input: Partial<DriveTextSettings>): Promise<DriveTextSettings> {
	const settings = normalizeDriveTextSettings({ ...(await getDriveTextSettings(db)), ...input });
	await upsert(db, "ep_drive_text_settings",
		["id", "enabled", "max_file_bytes", "max_text_chars", "ocr_enabled", "sweep_batch", "updated_at"],
		["default", settings.enabled ? 1 : 0, settings.maxFileBytes, settings.maxTextChars, settings.ocrEnabled ? 1 : 0, settings.sweepBatch, Date.now()],
		["id"]);
	return settings;
}

export async function saveDriveTextRow(db: Db, row: DriveTextRow): Promise<void> {
	await ensureDriveTextTables(db);
	await upsert(db, "ep_drive_text_index",
		["item_id", "owner_id", "name", "content_type", "version_key", "revision", "size", "status", "source", "text", "text_norm", "char_count", "error", "indexed_at", "updated_at"],
		[row.item_id, row.owner_id, row.name, row.content_type, row.version_key, row.revision, row.size, row.status, row.source, row.text, row.text_norm, row.char_count, row.error, row.indexed_at, row.updated_at],
		["item_id"]);
}

export async function getDriveTextRow(db: Db, itemId: string): Promise<DriveTextRow | null> {
	await ensureDriveTextTables(db);
	return (await db.prepare(`SELECT * FROM ep_drive_text_index WHERE item_id = ? LIMIT 1`).bind(itemId).first<DriveTextRow>()) ?? null;
}

/** Permanent Drive deletion hook; best-effort like purgeRagItems. */
export async function purgeDriveTextItems(db: Db, itemIds: string[]): Promise<void> {
	if (!itemIds.length) return;
	try {
		for (let index = 0; index < itemIds.length; index += 50) {
			const slice = itemIds.slice(index, index + 50);
			const placeholders = slice.map(() => "?").join(", ");
			await db.prepare(`DELETE FROM ep_drive_text_index WHERE item_id IN (${placeholders})`).bind(...slice).run();
		}
	} catch {
		// Table not created yet: nothing to purge.
	}
}

/** Admin purge: drops the whole content index (settings are kept). */
export async function purgeDriveTextIndex(db: Db): Promise<void> {
	await ensureDriveTextTables(db);
	await db.prepare(`DELETE FROM ep_drive_text_index`).run();
}

/**
 * Lexical prefilter: rows whose folded text contains at least one query
 * term. The ACL/version gate in service.ts decides which of these the
 * caller may actually see, so this intentionally does not filter by owner.
 */
export async function findDriveTextCandidates(db: Db, terms: string[], limit = 300): Promise<DriveTextRow[]> {
	await ensureDriveTextTables(db);
	const usable = [...new Set(terms.filter((term) => term.length >= 2))].slice(0, 8);
	if (!usable.length) return [];
	const clauses = usable.map(() => `text_norm LIKE ? ESCAPE '!'`).join(" OR ");
	const patterns = usable.map((term) => `%${term.replace(/[!%_]/g, "!$&")}%`);
	const { results } = await db.prepare(
		`SELECT * FROM ep_drive_text_index WHERE status = 'indexed' AND (${clauses}) LIMIT ?`,
	).bind(...patterns, limit).all<DriveTextRow>();
	return results ?? [];
}

export async function driveTextIndexStatus(db: Db): Promise<{ indexed: number; skipped: number; error: number; chars: number; lastIndexedAt: number | null }> {
	await ensureDriveTextTables(db);
	const row = await db.prepare(
		`SELECT
			SUM(CASE WHEN status = 'indexed' THEN 1 ELSE 0 END) AS indexed,
			SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped,
			SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS error,
			COALESCE(SUM(char_count), 0) AS chars,
			MAX(indexed_at) AS last_indexed_at
		 FROM ep_drive_text_index`,
	).first<Record<string, unknown>>();
	return {
		indexed: Number(row?.indexed ?? 0),
		skipped: Number(row?.skipped ?? 0),
		error: Number(row?.error ?? 0),
		chars: Number(row?.chars ?? 0),
		lastIndexedAt: row?.last_indexed_at ? Number(row.last_indexed_at) : null,
	};
}
