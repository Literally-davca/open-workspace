/*
 * External storage persistence. Tables are created by migration
 * (0140 / pg+mysql 0064); ensureExternalStorageTables mirrors the DDL.
 * The feature is OFF by default: ep_external_storage_settings starts with
 * enabled=0 and allow_user_mounts=0, so nothing is reachable until an
 * admin turns it on. Credentials live only in secret_encrypted
 * (crypto.ts, fail-closed); config_json never holds secrets.
 */

import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";
import type { ExternalMountConfig, ExternalMountKind } from "./core";

type Db = CloudflareEnv["DB"];

export type ExternalStorageSettings = {
	enabled: boolean;
	allowUserMounts: boolean;
	allowPrivateEndpoints: boolean;
	maxUploadBytes: number;
	maxMountsPerUser: number;
};

export const DEFAULT_EXTERNAL_STORAGE_SETTINGS: ExternalStorageSettings = {
	enabled: false,
	allowUserMounts: false,
	allowPrivateEndpoints: false,
	maxUploadBytes: 100 * 1024 * 1024,
	maxMountsPerUser: 10,
};

export function normalizeExternalStorageSettings(input: Partial<ExternalStorageSettings> | null | undefined): ExternalStorageSettings {
	const base = { ...DEFAULT_EXTERNAL_STORAGE_SETTINGS, ...input };
	const clamp = (value: unknown, fallback: number, min: number, max: number) => {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
	};
	return {
		enabled: base.enabled === true,
		allowUserMounts: base.allowUserMounts === true,
		allowPrivateEndpoints: base.allowPrivateEndpoints === true,
		maxUploadBytes: clamp(base.maxUploadBytes, DEFAULT_EXTERNAL_STORAGE_SETTINGS.maxUploadBytes, 1024 * 1024, 2 * 1024 * 1024 * 1024),
		maxMountsPerUser: clamp(base.maxMountsPerUser, DEFAULT_EXTERNAL_STORAGE_SETTINGS.maxMountsPerUser, 1, 100),
	};
}

export type ExternalMountRow = {
	id: string;
	owner_id: string;
	created_by: string;
	name: string;
	kind: string;
	visibility: string;
	read_only: number;
	enabled: number;
	config_json: string;
	secret_encrypted: string | null;
	last_error: string | null;
	last_checked_at: number | null;
	created_at: number;
	updated_at: number;
};

export type ExternalMountDto = {
	id: string;
	name: string;
	kind: ExternalMountKind;
	visibility: "private" | "all";
	readOnly: boolean;
	enabled: boolean;
	ownerId: string;
	mine: boolean;
	implemented: boolean;
	config: ExternalMountConfig;
	hasCredentials: boolean;
	lastError: string | null;
	lastCheckedAt: number | null;
	createdAt: number;
	updatedAt: number;
};

export async function ensureExternalStorageTables(db: Db): Promise<void> {
	const text = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_external_storage_settings (
			id VARCHAR(32) PRIMARY KEY,
			enabled INTEGER NOT NULL DEFAULT 0,
			allow_user_mounts INTEGER NOT NULL DEFAULT 0,
			allow_private_endpoints INTEGER NOT NULL DEFAULT 0,
			max_upload_bytes BIGINT NOT NULL DEFAULT 104857600,
			max_mounts_per_user INTEGER NOT NULL DEFAULT 10,
			updated_at BIGINT NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS ep_external_mounts (
			id VARCHAR(191) PRIMARY KEY,
			owner_id VARCHAR(191) NOT NULL,
			created_by VARCHAR(191) NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			kind VARCHAR(16) NOT NULL DEFAULT 's3',
			visibility VARCHAR(16) NOT NULL DEFAULT 'private',
			read_only INTEGER NOT NULL DEFAULT 0,
			enabled INTEGER NOT NULL DEFAULT 1,
			config_json ${text} NOT NULL,
			secret_encrypted ${text},
			last_error TEXT,
			last_checked_at BIGINT,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
	];
	for (const statement of statements) await db.prepare(statement).run();
	for (const statement of [
		`CREATE INDEX IF NOT EXISTS ep_external_mounts_owner_idx ON ep_external_mounts (owner_id, created_at)`,
		`CREATE INDEX IF NOT EXISTS ep_external_mounts_visibility_idx ON ep_external_mounts (visibility, enabled)`,
	]) {
		await db.prepare(statement).run().catch(() => undefined);
	}
}

async function upsert(db: Db, table: string, columns: string[], values: unknown[], conflictColumns: string[]): Promise<void> {
	const placeholders = columns.map(() => "?").join(", ");
	const updates = columns.filter((column) => !conflictColumns.includes(column));
	const clause = schemaDialect() === "mysql"
		? `ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column} = VALUES(${column})`).join(", ")}`
		: `ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${updates.map((column) => `${column} = excluded.${column}`).join(", ")}`;
	await db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ${clause}`).bind(...values).run();
}

export async function getExternalStorageSettings(db: Db): Promise<ExternalStorageSettings> {
	await ensureExternalStorageTables(db);
	const row = await db.prepare(`SELECT * FROM ep_external_storage_settings WHERE id = 'default' LIMIT 1`).first<Record<string, unknown>>();
	if (!row) return normalizeExternalStorageSettings(null);
	return normalizeExternalStorageSettings({
		enabled: Boolean(Number(row.enabled)),
		allowUserMounts: Boolean(Number(row.allow_user_mounts)),
		allowPrivateEndpoints: Boolean(Number(row.allow_private_endpoints)),
		maxUploadBytes: Number(row.max_upload_bytes),
		maxMountsPerUser: Number(row.max_mounts_per_user),
	});
}

export async function saveExternalStorageSettings(db: Db, input: Partial<ExternalStorageSettings>): Promise<ExternalStorageSettings> {
	const settings = normalizeExternalStorageSettings({ ...(await getExternalStorageSettings(db)), ...input });
	await upsert(db, "ep_external_storage_settings",
		["id", "enabled", "allow_user_mounts", "allow_private_endpoints", "max_upload_bytes", "max_mounts_per_user", "updated_at"],
		["default", settings.enabled ? 1 : 0, settings.allowUserMounts ? 1 : 0, settings.allowPrivateEndpoints ? 1 : 0, settings.maxUploadBytes, settings.maxMountsPerUser, Date.now()],
		["id"]);
	return settings;
}

export async function listExternalMounts(db: Db, userId: string): Promise<ExternalMountRow[]> {
	await ensureExternalStorageTables(db);
	const { results } = await db.prepare(
		`SELECT * FROM ep_external_mounts WHERE owner_id = ? OR visibility = 'all' ORDER BY created_at ASC LIMIT 200`,
	).bind(userId).all<ExternalMountRow>();
	return results ?? [];
}

export async function getExternalMount(db: Db, id: string): Promise<ExternalMountRow | null> {
	await ensureExternalStorageTables(db);
	return (await db.prepare(`SELECT * FROM ep_external_mounts WHERE id = ? LIMIT 1`).bind(id).first<ExternalMountRow>()) ?? null;
}

export async function countExternalMounts(db: Db, ownerId: string): Promise<number> {
	await ensureExternalStorageTables(db);
	const row = await db.prepare(`SELECT COUNT(*) AS n FROM ep_external_mounts WHERE owner_id = ?`).bind(ownerId).first<{ n: number }>();
	return Number(row?.n ?? 0);
}

export async function insertExternalMount(db: Db, row: Omit<ExternalMountRow, "id" | "created_at" | "updated_at" | "last_error" | "last_checked_at">): Promise<ExternalMountRow> {
	await ensureExternalStorageTables(db);
	const now = Date.now();
	const full: ExternalMountRow = { ...row, id: newId("extmnt"), last_error: null, last_checked_at: null, created_at: now, updated_at: now };
	await db.prepare(
		`INSERT INTO ep_external_mounts (id, owner_id, created_by, name, kind, visibility, read_only, enabled, config_json, secret_encrypted, last_error, last_checked_at, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).bind(full.id, full.owner_id, full.created_by, full.name, full.kind, full.visibility, full.read_only, full.enabled, full.config_json, full.secret_encrypted, null, null, now, now).run();
	return full;
}

export async function updateExternalMount(db: Db, id: string, patch: Partial<Pick<ExternalMountRow, "name" | "kind" | "visibility" | "read_only" | "enabled" | "config_json" | "secret_encrypted" | "last_error" | "last_checked_at">>): Promise<void> {
	const entries = Object.entries(patch);
	if (!entries.length) return;
	const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
	await db.prepare(`UPDATE ep_external_mounts SET ${assignments}, updated_at = ? WHERE id = ?`)
		.bind(...entries.map(([, value]) => value), Date.now(), id).run();
}

export async function deleteExternalMount(db: Db, id: string): Promise<void> {
	await ensureExternalStorageTables(db);
	await db.prepare(`DELETE FROM ep_external_mounts WHERE id = ?`).bind(id).run();
}
