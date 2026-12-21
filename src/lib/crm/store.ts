/*
 * OpenCRM persistence. Tables are created lazily with CREATE TABLE IF NOT
 * EXISTS like the other ep_* modules (mirrored by the numbered migrations
 * in all three dialects), so no migration has to land before an admin can
 * switch the module on.
 *
 * Own tables, not the OpenTables model: companies/contacts/deals/tickets/
 * activities have typed columns and real relations between them. Links to
 * OpenContacts, mail threads, calendar events and tasks are ids on the
 * activity/contact rows — the linked data itself stays in its own module.
 *
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT).
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";

export type CrmDb = CloudflareEnv["DB"];

export const CRM_TABLE_NAMES = [
	"ep_crm_companies",
	"ep_crm_contacts",
	"ep_crm_deals",
	"ep_crm_tickets",
	"ep_crm_activities",
] as const;

export async function ensureCrmTables(db: CrmDb): Promise<void> {
	await ensureOnce(db, "ep_crm", async () => {
		// MySQL TEXT caps at 64 KB; notes/descriptions/tags can be larger.
		const long = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_crm_companies (
				id VARCHAR(191) PRIMARY KEY,
				name TEXT NOT NULL,
				domain VARCHAR(253) NOT NULL DEFAULT '',
				website TEXT NOT NULL DEFAULT '',
				industry VARCHAR(120) NOT NULL DEFAULT '',
				email VARCHAR(320) NOT NULL DEFAULT '',
				phone VARCHAR(60) NOT NULL DEFAULT '',
				address TEXT NOT NULL DEFAULT '',
				notes ${long} NOT NULL DEFAULT '',
				tags_json ${long} NOT NULL DEFAULT '[]',
				owner_id VARCHAR(191),
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_crm_contacts (
				id VARCHAR(191) PRIMARY KEY,
				company_id VARCHAR(191),
				name TEXT NOT NULL,
				email VARCHAR(320) NOT NULL DEFAULT '',
				phone VARCHAR(60) NOT NULL DEFAULT '',
				title VARCHAR(160) NOT NULL DEFAULT '',
				notes ${long} NOT NULL DEFAULT '',
				tags_json ${long} NOT NULL DEFAULT '[]',
				contact_id VARCHAR(191),
				owner_id VARCHAR(191),
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_crm_deals (
				id VARCHAR(191) PRIMARY KEY,
				company_id VARCHAR(191),
				contact_id VARCHAR(191),
				title TEXT NOT NULL,
				stage VARCHAR(24) NOT NULL DEFAULT 'lead',
				value_minor BIGINT NOT NULL DEFAULT 0,
				currency VARCHAR(3) NOT NULL DEFAULT 'CZK',
				probability INTEGER NOT NULL DEFAULT 10,
				expected_close_date VARCHAR(10),
				owner_id VARCHAR(191),
				assignee_id VARCHAR(191),
				notes ${long} NOT NULL DEFAULT '',
				tags_json ${long} NOT NULL DEFAULT '[]',
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_crm_tickets (
				id VARCHAR(191) PRIMARY KEY,
				company_id VARCHAR(191),
				contact_id VARCHAR(191),
				subject TEXT NOT NULL,
				description ${long} NOT NULL DEFAULT '',
				status VARCHAR(16) NOT NULL DEFAULT 'open',
				priority VARCHAR(16) NOT NULL DEFAULT 'normal',
				assignee_id VARCHAR(191),
				due_at BIGINT,
				resolved_at BIGINT,
				tags_json ${long} NOT NULL DEFAULT '[]',
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_crm_activities (
				id VARCHAR(191) PRIMARY KEY,
				entity_type VARCHAR(16) NOT NULL,
				entity_id VARCHAR(191) NOT NULL,
				kind VARCHAR(16) NOT NULL DEFAULT 'note',
				title TEXT NOT NULL,
				body ${long} NOT NULL DEFAULT '',
				link_type VARCHAR(24),
				link_id VARCHAR(191),
				link_url TEXT,
				due_at BIGINT,
				done_at BIGINT,
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			// MySQL cannot index a TEXT column without a prefix length.
			schemaDialect() === "mysql"
				? "CREATE INDEX ep_crm_companies_name_idx ON ep_crm_companies (name(191))"
				: "CREATE INDEX ep_crm_companies_name_idx ON ep_crm_companies (name)",
			"CREATE INDEX ep_crm_contacts_company_idx ON ep_crm_contacts (company_id)",
			"CREATE INDEX ep_crm_contacts_email_idx ON ep_crm_contacts (email)",
			"CREATE INDEX ep_crm_deals_stage_idx ON ep_crm_deals (stage, updated_at)",
			"CREATE INDEX ep_crm_deals_company_idx ON ep_crm_deals (company_id)",
			"CREATE INDEX ep_crm_tickets_status_idx ON ep_crm_tickets (status, priority, due_at)",
			"CREATE INDEX ep_crm_tickets_company_idx ON ep_crm_tickets (company_id)",
			"CREATE INDEX ep_crm_activities_entity_idx ON ep_crm_activities (entity_type, entity_id, created_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}
