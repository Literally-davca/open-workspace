/*
 * OpenTables persistence. Tables are created lazily with CREATE TABLE IF NOT
 * EXISTS like the other ep_* modules (mirrored by the numbered migrations in
 * all three dialects), so no migration has to land before an admin can switch
 * the module on.
 *
 * - ep_tables_bases: one Airtable-style base; public_token is the read-only
 *   share link secret (null = link off), stored only while the link is on.
 * - ep_tables_members: viewer/editor grants on a base (owner is on the base).
 * - ep_tables_tables / ep_tables_fields / ep_tables_views: schema + views.
 *   Field options and view config are JSON (choices, linked table, filters…).
 * - ep_tables_records: values_json keyed by field id (see core.ts).
 *
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT).
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";

export type TablesDb = CloudflareEnv["DB"];

export const TABLES_TABLE_NAMES = [
	"ep_tables_bases",
	"ep_tables_members",
	"ep_tables_tables",
	"ep_tables_fields",
	"ep_tables_views",
	"ep_tables_records",
] as const;

export type BaseRow = {
	id: string;
	owner_id: string;
	name: string;
	description: string;
	public_token: string | null;
	created_at: number;
	updated_at: number;
};

export type TableRow = {
	id: string;
	base_id: string;
	name: string;
	sort_order: number;
	created_at: number;
	updated_at: number;
};

export type FieldRow = {
	id: string;
	table_id: string;
	name: string;
	type: string;
	options_json: string;
	sort_order: number;
	created_at: number;
	updated_at: number;
};

export type ViewRow = {
	id: string;
	table_id: string;
	name: string;
	kind: string;
	config_json: string;
	sort_order: number;
	created_at: number;
	updated_at: number;
};

export type RecordRow = {
	id: string;
	table_id: string;
	values_json: string;
	created_by: string;
	created_at: number;
	updated_at: number;
};

export async function ensureTablesTables(db: TablesDb): Promise<void> {
	await ensureOnce(db, "ep_tables", async () => {
		// MySQL TEXT caps at 64 KB; record values can be larger.
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_tables_bases (
				id VARCHAR(191) PRIMARY KEY,
				owner_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				public_token VARCHAR(191) UNIQUE,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_tables_members (
				base_id VARCHAR(191) NOT NULL,
				user_id VARCHAR(191) NOT NULL,
				role VARCHAR(16) NOT NULL DEFAULT 'viewer',
				created_at BIGINT NOT NULL,
				PRIMARY KEY (base_id, user_id)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_tables_tables (
				id VARCHAR(191) PRIMARY KEY,
				base_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_tables_fields (
				id VARCHAR(191) PRIMARY KEY,
				table_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				type VARCHAR(32) NOT NULL,
				options_json ${json} NOT NULL DEFAULT '{}',
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_tables_views (
				id VARCHAR(191) PRIMARY KEY,
				table_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				kind VARCHAR(16) NOT NULL DEFAULT 'grid',
				config_json ${json} NOT NULL DEFAULT '{"filters":[],"sorts":[]}',
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_tables_records (
				id VARCHAR(191) PRIMARY KEY,
				table_id VARCHAR(191) NOT NULL,
				values_json ${json} NOT NULL DEFAULT '{}',
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			"CREATE INDEX ep_tables_bases_owner_idx ON ep_tables_bases (owner_id, updated_at)",
			"CREATE INDEX ep_tables_members_user_idx ON ep_tables_members (user_id)",
			"CREATE INDEX ep_tables_tables_base_idx ON ep_tables_tables (base_id, sort_order)",
			"CREATE INDEX ep_tables_fields_table_idx ON ep_tables_fields (table_id, sort_order)",
			"CREATE INDEX ep_tables_views_table_idx ON ep_tables_views (table_id, sort_order)",
			"CREATE INDEX ep_tables_records_table_idx ON ep_tables_records (table_id, created_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}
