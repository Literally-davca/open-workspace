-- OpenCRM: companies, contacts, deals, tickets, activities (also created lazily by the module).
CREATE TABLE IF NOT EXISTS ep_crm_companies (id VARCHAR(191) PRIMARY KEY, name TEXT NOT NULL, domain VARCHAR(253) NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', industry VARCHAR(120) NOT NULL DEFAULT '', email VARCHAR(320) NOT NULL DEFAULT '', phone VARCHAR(60) NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', notes LONGTEXT NOT NULL DEFAULT '', tags_json LONGTEXT NOT NULL DEFAULT '[]', owner_id VARCHAR(191), created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_crm_contacts (id VARCHAR(191) PRIMARY KEY, company_id VARCHAR(191), name TEXT NOT NULL, email VARCHAR(320) NOT NULL DEFAULT '', phone VARCHAR(60) NOT NULL DEFAULT '', title VARCHAR(160) NOT NULL DEFAULT '', notes LONGTEXT NOT NULL DEFAULT '', tags_json LONGTEXT NOT NULL DEFAULT '[]', contact_id VARCHAR(191), owner_id VARCHAR(191), created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_crm_deals (id VARCHAR(191) PRIMARY KEY, company_id VARCHAR(191), contact_id VARCHAR(191), title TEXT NOT NULL, stage VARCHAR(24) NOT NULL DEFAULT 'lead', value_minor BIGINT NOT NULL DEFAULT 0, currency VARCHAR(3) NOT NULL DEFAULT 'CZK', probability INTEGER NOT NULL DEFAULT 10, expected_close_date VARCHAR(10), owner_id VARCHAR(191), assignee_id VARCHAR(191), notes LONGTEXT NOT NULL DEFAULT '', tags_json LONGTEXT NOT NULL DEFAULT '[]', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_crm_tickets (id VARCHAR(191) PRIMARY KEY, company_id VARCHAR(191), contact_id VARCHAR(191), subject TEXT NOT NULL, description LONGTEXT NOT NULL DEFAULT '', status VARCHAR(16) NOT NULL DEFAULT 'open', priority VARCHAR(16) NOT NULL DEFAULT 'normal', assignee_id VARCHAR(191), due_at BIGINT, resolved_at BIGINT, tags_json LONGTEXT NOT NULL DEFAULT '[]', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_crm_activities (id VARCHAR(191) PRIMARY KEY, entity_type VARCHAR(16) NOT NULL, entity_id VARCHAR(191) NOT NULL, kind VARCHAR(16) NOT NULL DEFAULT 'note', title TEXT NOT NULL, body LONGTEXT NOT NULL DEFAULT '', link_type VARCHAR(24), link_id VARCHAR(191), link_url TEXT, due_at BIGINT, done_at BIGINT, created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_crm_companies_name_idx ON ep_crm_companies (name(191));
--> statement-breakpoint
CREATE INDEX ep_crm_contacts_company_idx ON ep_crm_contacts (company_id);
--> statement-breakpoint
CREATE INDEX ep_crm_contacts_email_idx ON ep_crm_contacts (email);
--> statement-breakpoint
CREATE INDEX ep_crm_deals_stage_idx ON ep_crm_deals (stage, updated_at);
--> statement-breakpoint
CREATE INDEX ep_crm_deals_company_idx ON ep_crm_deals (company_id);
--> statement-breakpoint
CREATE INDEX ep_crm_tickets_status_idx ON ep_crm_tickets (status, priority, due_at);
--> statement-breakpoint
CREATE INDEX ep_crm_tickets_company_idx ON ep_crm_tickets (company_id);
--> statement-breakpoint
CREATE INDEX ep_crm_activities_entity_idx ON ep_crm_activities (entity_type, entity_id, created_at);
