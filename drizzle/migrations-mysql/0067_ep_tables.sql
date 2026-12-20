-- OpenTables: bases, members, tables, fields, views, records (also created lazily by the module).
CREATE TABLE IF NOT EXISTS ep_tables_bases (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', public_token VARCHAR(191) UNIQUE, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tables_members (base_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(16) NOT NULL DEFAULT 'viewer', created_at BIGINT NOT NULL, PRIMARY KEY (base_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tables_tables (id VARCHAR(191) PRIMARY KEY, base_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tables_fields (id VARCHAR(191) PRIMARY KEY, table_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, type VARCHAR(32) NOT NULL, options_json LONGTEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tables_views (id VARCHAR(191) PRIMARY KEY, table_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, kind VARCHAR(16) NOT NULL DEFAULT 'grid', config_json LONGTEXT NOT NULL DEFAULT '{"filters":[],"sorts":[]}', sort_order INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tables_records (id VARCHAR(191) PRIMARY KEY, table_id VARCHAR(191) NOT NULL, values_json LONGTEXT NOT NULL DEFAULT '{}', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_tables_bases_owner_idx ON ep_tables_bases (owner_id, updated_at);
--> statement-breakpoint
CREATE INDEX ep_tables_members_user_idx ON ep_tables_members (user_id);
--> statement-breakpoint
CREATE INDEX ep_tables_tables_base_idx ON ep_tables_tables (base_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_tables_fields_table_idx ON ep_tables_fields (table_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_tables_views_table_idx ON ep_tables_views (table_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_tables_records_table_idx ON ep_tables_records (table_id, created_at);
