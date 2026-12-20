/*
 * OpenMarket persistence. Two tables, created lazily with CREATE TABLE IF
 * NOT EXISTS like the other ep_* modules, so no migration has to land
 * before the module can be switched on; the integration patch may add
 * numbered migrations mirroring this DDL.
 *
 * - ep_market_addons: private add-on manifests registered by an admin.
 *   The official catalog lives in code (catalog.ts), not in this table.
 * - ep_market_installs: one row per installed add-on on this instance.
 *   The API token itself is an ordinary api_keys row (see core.ts);
 *   api_key_id points at it and token_prefix is kept only for display.
 *   There is deliberately no token hash column here — the hash lives in
 *   api_keys.key_sha256, written by the existing generateApiKey().
 *
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT).
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import type { MarketManifest } from "./core";

type Db = CloudflareEnv["DB"];

export type MarketAddonRow = {
	id: string;
	manifest_json: string;
	created_by: string;
	created_at: number;
	updated_at: number;
};

export type MarketInstallRow = {
	id: string;
	addon_id: string;
	source: string; // "official" | "private"
	enabled: number;
	granted_scopes: string; // JSON list of manifest scopes
	mailbox_ids: string; // JSON list of mailbox ids the token may reach
	api_key_id: string | null;
	token_prefix: string | null;
	token_created_at: number | null;
	token_revoked_at: number | null;
	installed_by: string;
	created_at: number;
	updated_at: number;
};

export async function ensureMarketTables(db: Db): Promise<void> {
	await ensureOnce(db, "ep_market", async () => {
		// MySQL TEXT caps at 64 KB; manifests/scopes are small, but keep the
		// same widening rule as the other ep_* modules.
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_market_addons (
				id VARCHAR(191) PRIMARY KEY,
				manifest_json ${json} NOT NULL,
				created_by VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_market_installs (
				id VARCHAR(191) PRIMARY KEY,
				addon_id VARCHAR(191) NOT NULL,
				source VARCHAR(16) NOT NULL DEFAULT 'private',
				enabled INTEGER NOT NULL DEFAULT 1,
				granted_scopes ${json} NOT NULL DEFAULT '[]',
				mailbox_ids ${json} NOT NULL DEFAULT '[]',
				api_key_id VARCHAR(191),
				token_prefix VARCHAR(32),
				token_created_at BIGINT,
				token_revoked_at BIGINT,
				installed_by VARCHAR(191) NOT NULL,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL,
				UNIQUE (addon_id)
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			"CREATE INDEX ep_market_installs_enabled_idx ON ep_market_installs (enabled, created_at)",
			"CREATE INDEX ep_market_installs_key_idx ON ep_market_installs (api_key_id)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}

/* ---------------------------------------------------------- private add-ons */

export async function listPrivateAddons(db: Db): Promise<MarketAddonRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_market_addons ORDER BY created_at ASC, id ASC LIMIT 200")
		.all<MarketAddonRow>();
	return results ?? [];
}

export async function getPrivateAddon(db: Db, id: string): Promise<MarketAddonRow | null> {
	return db.prepare("SELECT * FROM ep_market_addons WHERE id = ? LIMIT 1").bind(id).first<MarketAddonRow>();
}

export async function insertPrivateAddon(db: Db, manifest: MarketManifest, createdBy: string, now: number): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_market_addons (id, manifest_json, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(manifest.id, JSON.stringify(manifest), createdBy, now, now)
		.run();
}

export async function deletePrivateAddon(db: Db, id: string): Promise<void> {
	await db.prepare("DELETE FROM ep_market_addons WHERE id = ?").bind(id).run();
}

/* ------------------------------------------------------------------ installs */

export async function listInstalls(db: Db): Promise<MarketInstallRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_market_installs ORDER BY created_at ASC, id ASC LIMIT 200")
		.all<MarketInstallRow>();
	return results ?? [];
}

export async function getInstall(db: Db, id: string): Promise<MarketInstallRow | null> {
	return db.prepare("SELECT * FROM ep_market_installs WHERE id = ? LIMIT 1").bind(id).first<MarketInstallRow>();
}

export async function getInstallByAddon(db: Db, addonId: string): Promise<MarketInstallRow | null> {
	return db
		.prepare("SELECT * FROM ep_market_installs WHERE addon_id = ? LIMIT 1")
		.bind(addonId)
		.first<MarketInstallRow>();
}

export async function insertInstall(db: Db, row: MarketInstallRow): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_market_installs
			 (id, addon_id, source, enabled, granted_scopes, mailbox_ids, api_key_id, token_prefix,
			  token_created_at, token_revoked_at, installed_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			row.id,
			row.addon_id,
			row.source,
			row.enabled,
			row.granted_scopes,
			row.mailbox_ids,
			row.api_key_id,
			row.token_prefix,
			row.token_created_at,
			row.token_revoked_at,
			row.installed_by,
			row.created_at,
			row.updated_at,
		)
		.run();
}

export async function updateInstall(
	db: Db,
	id: string,
	fields: Partial<
		Pick<
			MarketInstallRow,
			| "enabled"
			| "granted_scopes"
			| "mailbox_ids"
			| "api_key_id"
			| "token_prefix"
			| "token_created_at"
			| "token_revoked_at"
		>
	>,
	now: number,
): Promise<void> {
	const entries = Object.entries(fields);
	if (entries.length === 0) return;
	const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
	await db
		.prepare(`UPDATE ep_market_installs SET ${assignments}, updated_at = ? WHERE id = ?`)
		.bind(...entries.map(([, value]) => value), now, id)
		.run();
}

export async function deleteInstall(db: Db, id: string): Promise<void> {
	await db.prepare("DELETE FROM ep_market_installs WHERE id = ?").bind(id).run();
}
