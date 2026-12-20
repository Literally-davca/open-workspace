/*
 * OpenVault persistence. Tables are created lazily with CREATE TABLE IF NOT
 * EXISTS like the other ep_* modules (ep_sign_*, ep_automate_*), so no
 * migration has to land before the module can be switched on; the
 * integration patch may add numbered migrations mirroring this DDL.
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT).
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";
import type { VaultHoldScope, VaultPolicy, VaultSource } from "./core";

type Db = CloudflareEnv["DB"];

export type VaultPolicyRow = {
	source: string;
	enabled: number;
	retention_days: number | null;
	updated_by: string | null;
	updated_at: number;
};

export type VaultHoldRow = {
	id: string;
	user_id: string | null;
	source: string;
	item_id: string | null;
	reason: string;
	created_by: string;
	created_at: number;
	released_by: string | null;
	released_at: number | null;
	release_reason: string | null;
};

export type VaultItemRow = {
	id: string;
	source: string;
	source_item_id: string;
	owner_id: string;
	title: string;
	participants: string;
	item_created_at: number;
	snapshot_at: number;
	content_hash: string;
	content_text: string;
	metadata_json: string;
	size_bytes: number;
	state: string;
};

export type VaultExportRow = {
	id: string;
	created_by: string;
	created_at: number;
	criteria_json: string;
	item_count: number;
	manifest_hash: string;
	manifest_json: string;
	download_count: number;
	last_downloaded_at: number | null;
	last_downloaded_by: string | null;
};

export async function ensureVaultTables(db: Db): Promise<void> {
	await ensureOnce(db, "ep_vault", async () => {
		// MySQL TEXT caps at 64 KB; content snapshots and export manifests
		// are larger, so those columns widen on MySQL only (same rule as
		// ep_sign_* / ep_automate_*).
		const longText = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_vault_policies (
				source VARCHAR(16) PRIMARY KEY,
				enabled INTEGER NOT NULL DEFAULT 0,
				retention_days INTEGER,
				updated_by VARCHAR(191),
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
			`CREATE TABLE IF NOT EXISTS ep_vault_holds (
				id VARCHAR(191) PRIMARY KEY,
				user_id VARCHAR(191),
				source VARCHAR(16) NOT NULL DEFAULT 'all',
				item_id VARCHAR(191),
				reason TEXT NOT NULL,
				created_by VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				released_by VARCHAR(191),
				released_at BIGINT,
				release_reason TEXT
			)`,
			`CREATE TABLE IF NOT EXISTS ep_vault_items (
				id VARCHAR(191) PRIMARY KEY,
				source VARCHAR(16) NOT NULL,
				source_item_id VARCHAR(191) NOT NULL,
				owner_id VARCHAR(191) NOT NULL,
				title TEXT NOT NULL DEFAULT '',
				participants TEXT NOT NULL DEFAULT '',
				item_created_at BIGINT NOT NULL DEFAULT 0,
				snapshot_at BIGINT NOT NULL DEFAULT 0,
				content_hash VARCHAR(64) NOT NULL DEFAULT '',
				content_text ${longText} NOT NULL,
				metadata_json ${longText} NOT NULL,
				size_bytes BIGINT NOT NULL DEFAULT 0,
				state VARCHAR(16) NOT NULL DEFAULT 'indexed',
				UNIQUE (source, source_item_id)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_vault_exports (
				id VARCHAR(191) PRIMARY KEY,
				created_by VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				criteria_json TEXT NOT NULL DEFAULT '{}',
				item_count INTEGER NOT NULL DEFAULT 0,
				manifest_hash VARCHAR(64) NOT NULL DEFAULT '',
				manifest_json ${longText} NOT NULL,
				download_count INTEGER NOT NULL DEFAULT 0,
				last_downloaded_at BIGINT,
				last_downloaded_by VARCHAR(191)
			)`,
		];
		for (const statement of statements) {
			await db.prepare(statement).run();
		}
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			"CREATE INDEX ep_vault_holds_active_idx ON ep_vault_holds (released_at, user_id, source)",
			"CREATE INDEX ep_vault_items_owner_idx ON ep_vault_items (owner_id, source, item_created_at)",
			"CREATE INDEX ep_vault_items_created_idx ON ep_vault_items (source, item_created_at)",
			"CREATE INDEX ep_vault_exports_created_idx ON ep_vault_exports (created_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}

/* ------------------------------------------------------------------ */
/* Policies                                                            */
/* ------------------------------------------------------------------ */

export async function listStoredPolicies(db: Db): Promise<VaultPolicyRow[]> {
	const { results } = await db
		.prepare("SELECT source, enabled, retention_days, updated_by, updated_at FROM ep_vault_policies")
		.all<VaultPolicyRow>();
	return results ?? [];
}

export async function savePolicy(db: Db, policy: VaultPolicy, updatedBy: string, now: number): Promise<void> {
	const { upsertRow } = await import("@/lib/upsert");
	await upsertRow(
		db,
		"ep_vault_policies",
		["source", "enabled", "retention_days", "updated_by", "updated_at"],
		[policy.source, policy.enabled ? 1 : 0, policy.retentionDays, updatedBy, now],
		["source"],
	);
}

/* ------------------------------------------------------------------ */
/* Holds                                                               */
/* ------------------------------------------------------------------ */

const HOLD_COLS =
	"id, user_id, source, item_id, reason, created_by, created_at, released_by, released_at, release_reason";

export async function listHolds(db: Db, includeReleased = true): Promise<VaultHoldRow[]> {
	const sql = includeReleased
		? `SELECT ${HOLD_COLS} FROM ep_vault_holds ORDER BY created_at DESC LIMIT 500`
		: `SELECT ${HOLD_COLS} FROM ep_vault_holds WHERE released_at IS NULL ORDER BY created_at DESC LIMIT 500`;
	const { results } = await db.prepare(sql).all<VaultHoldRow>();
	return results ?? [];
}

export async function listActiveHolds(db: Db): Promise<VaultHoldRow[]> {
	return listHolds(db, false);
}

export async function getHold(db: Db, id: string): Promise<VaultHoldRow | null> {
	return db.prepare(`SELECT ${HOLD_COLS} FROM ep_vault_holds WHERE id = ? LIMIT 1`).bind(id).first<VaultHoldRow>();
}

export async function insertHold(
	db: Db,
	input: { userId: string | null; source: VaultHoldScope; itemId: string | null; reason: string },
	createdBy: string,
	now: number,
): Promise<VaultHoldRow> {
	const id = newId("vhold");
	await db
		.prepare(
			"INSERT INTO ep_vault_holds (id, user_id, source, item_id, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(id, input.userId, input.source, input.itemId, input.reason, createdBy, now)
		.run();
	return (await getHold(db, id))!;
}

export async function releaseHold(
	db: Db,
	id: string,
	releasedBy: string,
	releaseReason: string,
	now: number,
): Promise<VaultHoldRow | null> {
	await db
		.prepare(
			"UPDATE ep_vault_holds SET released_by = ?, released_at = ?, release_reason = ? WHERE id = ? AND released_at IS NULL",
		)
		.bind(releasedBy, now, releaseReason, id)
		.run();
	return getHold(db, id);
}

/* ------------------------------------------------------------------ */
/* Items                                                               */
/* ------------------------------------------------------------------ */

export const VAULT_ITEM_COLS =
	"id, source, source_item_id, owner_id, title, participants, item_created_at, snapshot_at, content_hash, content_text, metadata_json, size_bytes, state";

export async function upsertVaultItem(
	db: Db,
	item: {
		source: VaultSource;
		sourceItemId: string;
		ownerId: string;
		title: string;
		participants: string;
		itemCreatedAt: number;
		snapshotAt: number;
		contentHash: string;
		contentText: string;
		metadataJson: string;
		sizeBytes: number;
	},
): Promise<void> {
	const { upsertRow } = await import("@/lib/upsert");
	// Keep the row id stable across re-indexing (exports reference it).
	const existing = await db
		.prepare("SELECT id FROM ep_vault_items WHERE source = ? AND source_item_id = ? LIMIT 1")
		.bind(item.source, item.sourceItemId)
		.first<{ id: string }>();
	await upsertRow(
		db,
		"ep_vault_items",
		[
			"id",
			"source",
			"source_item_id",
			"owner_id",
			"title",
			"participants",
			"item_created_at",
			"snapshot_at",
			"content_hash",
			"content_text",
			"metadata_json",
			"size_bytes",
			"state",
		],
		[
			existing?.id ?? newId("vitem"),
			item.source,
			item.sourceItemId,
			item.ownerId,
			item.title,
			item.participants,
			item.itemCreatedAt,
			item.snapshotAt,
			item.contentHash,
			item.contentText,
			item.metadataJson,
			item.sizeBytes,
			"indexed",
		],
		["source", "source_item_id"],
	);
}

export async function countVaultItems(db: Db): Promise<{ source: string; state: string; count: number }[]> {
	const { results } = await db
		.prepare("SELECT source, state, COUNT(*) AS count FROM ep_vault_items GROUP BY source, state")
		.all<{ source: string; state: string; count: number }>();
	return (results ?? []).map((row) => ({ ...row, count: Number(row.count) }));
}

/** Newest snapshot time in the index (epoch ms), null when never indexed. */
export async function lastVaultSnapshotAt(db: Db): Promise<number | null> {
	const row = await db
		.prepare("SELECT MAX(snapshot_at) AS last_at FROM ep_vault_items")
		.first<{ last_at: number | null }>();
	return row?.last_at === null || row?.last_at === undefined ? null : Number(row.last_at);
}

export async function markVaultItemPurged(db: Db, id: string): Promise<void> {
	// Tombstone: keep metadata + hash for the audit trail, drop the content.
	await db
		.prepare("UPDATE ep_vault_items SET state = 'purged', content_text = '' WHERE id = ?")
		.bind(id)
		.run();
}

/* ------------------------------------------------------------------ */
/* Exports                                                             */
/* ------------------------------------------------------------------ */

const EXPORT_META_COLS =
	"id, created_by, created_at, criteria_json, item_count, manifest_hash, download_count, last_downloaded_at, last_downloaded_by";

export type VaultExportMetaRow = Omit<VaultExportRow, "manifest_json">;

export async function insertExport(
	db: Db,
	row: { id: string; createdBy: string; createdAt: number; criteriaJson: string; itemCount: number; manifestHash: string; manifestJson: string },
): Promise<void> {
	await db
		.prepare(
			"INSERT INTO ep_vault_exports (id, created_by, created_at, criteria_json, item_count, manifest_hash, manifest_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(row.id, row.createdBy, row.createdAt, row.criteriaJson, row.itemCount, row.manifestHash, row.manifestJson)
		.run();
}

export async function listExports(db: Db): Promise<VaultExportMetaRow[]> {
	const { results } = await db
		.prepare(`SELECT ${EXPORT_META_COLS} FROM ep_vault_exports ORDER BY created_at DESC LIMIT 100`)
		.all<VaultExportMetaRow>();
	return results ?? [];
}

export async function getExport(db: Db, id: string): Promise<VaultExportRow | null> {
	return db
		.prepare(`SELECT ${EXPORT_META_COLS}, manifest_json FROM ep_vault_exports WHERE id = ? LIMIT 1`)
		.bind(id)
		.first<VaultExportRow>();
}

export async function recordExportDownload(db: Db, id: string, userId: string, now: number): Promise<void> {
	await db
		.prepare(
			"UPDATE ep_vault_exports SET download_count = download_count + 1, last_downloaded_at = ?, last_downloaded_by = ? WHERE id = ?",
		)
		.bind(now, userId, id)
		.run();
}
