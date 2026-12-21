/*
 * OpenAccounting persistence. Tables are created lazily with CREATE TABLE IF
 * NOT EXISTS like the other ep_* modules (mirrored by the numbered
 * migrations in all three dialects), so no migration has to land before an
 * admin can switch the module on.
 *
 * - ep_accounting_settings: one row ('default'), the subject + plugin
 *   settings as JSON (mode, VAT payer, scope, series…).
 * - ep_accounting_access: users an admin granted accounting access to
 *   (admins always have access; nobody else does).
 * - ep_accounting_partners: reusable counterparties.
 * - ep_accounting_invoices: issued/received invoices; items and the VAT
 *   breakdown are JSON, totals are integer minor units. (direction, number)
 *   is unique so a number can never be handed out twice.
 * - ep_accounting_transactions: income/expense ledger (minor units).
 *
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT),
 * dates are YYYY-MM-DD strings.
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";

export type AccountingDb = CloudflareEnv["DB"];

export const ACCOUNTING_TABLE_NAMES = [
	"ep_accounting_settings",
	"ep_accounting_access",
	"ep_accounting_partners",
	"ep_accounting_invoices",
	"ep_accounting_transactions",
] as const;

export type SettingsRow = { id: string; settings_json: string; updated_at: number; updated_by: string };
export type AccessRow = { user_id: string; granted_by: string; created_at: number };
export type PartnerRow = {
	id: string; name: string; ico: string; dic: string; street: string; city: string;
	zip: string; country: string; email: string; created_at: number; updated_at: number;
};
export type InvoiceRow = {
	id: string; direction: string; number: string | null; status: string;
	issue_date: string; taxable_date: string; due_date: string; currency: string;
	partner_json: string; items_json: string; vat_groups_json: string;
	net_minor: number; vat_minor: number; rounding_minor: number; total_minor: number;
	paid_minor: number; paid_date: string;
	payment_method: string; variable_symbol: string; constant_symbol: string; specific_symbol: string;
	bank_account: string; iban: string; note: string;
	attachment_drive_id: string; attachment_name: string;
	reminder_count: number; last_reminder_at: number | null;
	source: string; created_by: string; created_at: number; updated_at: number;
};
export type TransactionRow = {
	id: string; kind: string; date: string; description: string; category: string;
	amount_minor: number; vat_rate_bps: number | null; vat_minor: number;
	partner_name: string; invoice_id: string | null;
	attachment_drive_id: string; attachment_name: string;
	created_by: string; created_at: number; updated_at: number;
};

export const ACCOUNTING_DDL = (json: string): string[] => [
	`CREATE TABLE IF NOT EXISTS ep_accounting_settings (
		id VARCHAR(191) PRIMARY KEY,
		settings_json ${json} NOT NULL DEFAULT '{}',
		updated_at BIGINT NOT NULL DEFAULT 0,
		updated_by VARCHAR(191) NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS ep_accounting_access (
		user_id VARCHAR(191) PRIMARY KEY,
		granted_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_accounting_partners (
		id VARCHAR(191) PRIMARY KEY,
		name TEXT NOT NULL,
		ico VARCHAR(16) NOT NULL DEFAULT '',
		dic VARCHAR(16) NOT NULL DEFAULT '',
		street TEXT NOT NULL DEFAULT '',
		city TEXT NOT NULL DEFAULT '',
		zip VARCHAR(12) NOT NULL DEFAULT '',
		country VARCHAR(2) NOT NULL DEFAULT 'CZ',
		email TEXT NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_accounting_invoices (
		id VARCHAR(191) PRIMARY KEY,
		direction VARCHAR(16) NOT NULL,
		number VARCHAR(40),
		status VARCHAR(16) NOT NULL DEFAULT 'draft',
		issue_date VARCHAR(10) NOT NULL,
		taxable_date VARCHAR(10) NOT NULL,
		due_date VARCHAR(10) NOT NULL,
		currency VARCHAR(3) NOT NULL DEFAULT 'CZK',
		partner_json ${json} NOT NULL DEFAULT '{}',
		items_json ${json} NOT NULL DEFAULT '[]',
		vat_groups_json ${json} NOT NULL DEFAULT '[]',
		net_minor BIGINT NOT NULL DEFAULT 0,
		vat_minor BIGINT NOT NULL DEFAULT 0,
		rounding_minor BIGINT NOT NULL DEFAULT 0,
		total_minor BIGINT NOT NULL DEFAULT 0,
		paid_minor BIGINT NOT NULL DEFAULT 0,
		paid_date VARCHAR(10) NOT NULL DEFAULT '',
		payment_method VARCHAR(16) NOT NULL DEFAULT 'transfer',
		variable_symbol VARCHAR(10) NOT NULL DEFAULT '',
		constant_symbol VARCHAR(4) NOT NULL DEFAULT '',
		specific_symbol VARCHAR(10) NOT NULL DEFAULT '',
		bank_account VARCHAR(32) NOT NULL DEFAULT '',
		iban VARCHAR(34) NOT NULL DEFAULT '',
		note TEXT NOT NULL DEFAULT '',
		attachment_drive_id VARCHAR(191) NOT NULL DEFAULT '',
		attachment_name TEXT NOT NULL DEFAULT '',
		reminder_count INTEGER NOT NULL DEFAULT 0,
		last_reminder_at BIGINT,
		source VARCHAR(16) NOT NULL DEFAULT 'manual',
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL,
		UNIQUE (direction, number)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_accounting_transactions (
		id VARCHAR(191) PRIMARY KEY,
		kind VARCHAR(16) NOT NULL,
		date VARCHAR(10) NOT NULL,
		description TEXT NOT NULL,
		category VARCHAR(80) NOT NULL DEFAULT '',
		amount_minor BIGINT NOT NULL,
		vat_rate_bps INTEGER,
		vat_minor BIGINT NOT NULL DEFAULT 0,
		partner_name TEXT NOT NULL DEFAULT '',
		invoice_id VARCHAR(191),
		attachment_drive_id VARCHAR(191) NOT NULL DEFAULT '',
		attachment_name TEXT NOT NULL DEFAULT '',
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`,
];

export const ACCOUNTING_INDEXES = [
	"CREATE INDEX ep_accounting_invoices_dir_idx ON ep_accounting_invoices (direction, status, due_date)",
	"CREATE INDEX ep_accounting_invoices_partner_idx ON ep_accounting_invoices (direction, issue_date)",
	"CREATE INDEX ep_accounting_transactions_date_idx ON ep_accounting_transactions (date, kind)",
	"CREATE INDEX ep_accounting_transactions_invoice_idx ON ep_accounting_transactions (invoice_id)",
	"CREATE INDEX ep_accounting_partners_name_idx ON ep_accounting_partners (name)",
];

export async function ensureAccountingTables(db: AccountingDb): Promise<void> {
	await ensureOnce(db, "ep_accounting", async () => {
		// MySQL TEXT caps at 64 KB; invoice items JSON can be larger.
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		for (const statement of ACCOUNTING_DDL(json)) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of ACCOUNTING_INDEXES) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}
