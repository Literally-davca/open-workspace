-- OpenAccounting: settings, selected-user access, partners, invoices, income/expense ledger (also created lazily by the module).
CREATE TABLE IF NOT EXISTS ep_accounting_settings (id VARCHAR(191) PRIMARY KEY, settings_json LONGTEXT NOT NULL DEFAULT '{}', updated_at BIGINT NOT NULL DEFAULT 0, updated_by VARCHAR(191) NOT NULL DEFAULT '');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_accounting_access (user_id VARCHAR(191) PRIMARY KEY, granted_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_accounting_partners (id VARCHAR(191) PRIMARY KEY, name TEXT NOT NULL, ico VARCHAR(16) NOT NULL DEFAULT '', dic VARCHAR(16) NOT NULL DEFAULT '', street TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', zip VARCHAR(12) NOT NULL DEFAULT '', country VARCHAR(2) NOT NULL DEFAULT 'CZ', email TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_accounting_invoices (id VARCHAR(191) PRIMARY KEY, direction VARCHAR(16) NOT NULL, number VARCHAR(40), status VARCHAR(16) NOT NULL DEFAULT 'draft', issue_date VARCHAR(10) NOT NULL, taxable_date VARCHAR(10) NOT NULL, due_date VARCHAR(10) NOT NULL, currency VARCHAR(3) NOT NULL DEFAULT 'CZK', partner_json LONGTEXT NOT NULL DEFAULT '{}', items_json LONGTEXT NOT NULL DEFAULT '[]', vat_groups_json LONGTEXT NOT NULL DEFAULT '[]', net_minor BIGINT NOT NULL DEFAULT 0, vat_minor BIGINT NOT NULL DEFAULT 0, rounding_minor BIGINT NOT NULL DEFAULT 0, total_minor BIGINT NOT NULL DEFAULT 0, paid_minor BIGINT NOT NULL DEFAULT 0, paid_date VARCHAR(10) NOT NULL DEFAULT '', payment_method VARCHAR(16) NOT NULL DEFAULT 'transfer', variable_symbol VARCHAR(10) NOT NULL DEFAULT '', constant_symbol VARCHAR(4) NOT NULL DEFAULT '', specific_symbol VARCHAR(10) NOT NULL DEFAULT '', bank_account VARCHAR(32) NOT NULL DEFAULT '', iban VARCHAR(34) NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', attachment_drive_id VARCHAR(191) NOT NULL DEFAULT '', attachment_name TEXT NOT NULL DEFAULT '', reminder_count INTEGER NOT NULL DEFAULT 0, last_reminder_at BIGINT, source VARCHAR(16) NOT NULL DEFAULT 'manual', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (direction, number));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_accounting_transactions (id VARCHAR(191) PRIMARY KEY, kind VARCHAR(16) NOT NULL, date VARCHAR(10) NOT NULL, description TEXT NOT NULL, category VARCHAR(80) NOT NULL DEFAULT '', amount_minor BIGINT NOT NULL, vat_rate_bps INTEGER, vat_minor BIGINT NOT NULL DEFAULT 0, partner_name TEXT NOT NULL DEFAULT '', invoice_id VARCHAR(191), attachment_drive_id VARCHAR(191) NOT NULL DEFAULT '', attachment_name TEXT NOT NULL DEFAULT '', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_accounting_invoices_dir_idx ON ep_accounting_invoices (direction, status, due_date);
--> statement-breakpoint
CREATE INDEX ep_accounting_invoices_partner_idx ON ep_accounting_invoices (direction, issue_date);
--> statement-breakpoint
CREATE INDEX ep_accounting_transactions_date_idx ON ep_accounting_transactions (date, kind);
--> statement-breakpoint
CREATE INDEX ep_accounting_transactions_invoice_idx ON ep_accounting_transactions (invoice_id);
--> statement-breakpoint
CREATE INDEX ep_accounting_partners_name_idx ON ep_accounting_partners (name);
