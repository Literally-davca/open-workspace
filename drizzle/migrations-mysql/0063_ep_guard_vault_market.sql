-- Wave 3: OpenGuard, OpenVault, OpenMarket tables (also created lazily by the modules).
CREATE TABLE IF NOT EXISTS ep_guard_rules (id VARCHAR(191) PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, scope VARCHAR(16) NOT NULL DEFAULT 'all', action VARCHAR(16) NOT NULL DEFAULT 'monitor', detectors_json LONGTEXT NOT NULL, min_count INTEGER NOT NULL DEFAULT 1, created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_guard_incidents (id VARCHAR(191) PRIMARY KEY, rule_id VARCHAR(191), rule_name TEXT NOT NULL DEFAULT '', scope VARCHAR(16) NOT NULL, action VARCHAR(16) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'open', actor_id VARCHAR(191) NOT NULL DEFAULT '', actor_email VARCHAR(320) NOT NULL DEFAULT '', source_ref TEXT NOT NULL DEFAULT '', findings_json LONGTEXT NOT NULL DEFAULT '[]', finding_count INTEGER NOT NULL DEFAULT 0, ocr_status VARCHAR(48) NOT NULL DEFAULT 'scanned', created_at BIGINT NOT NULL, resolved_at BIGINT, resolved_by VARCHAR(191), resolution_note TEXT NOT NULL DEFAULT '');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_vault_policies (source VARCHAR(16) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, retention_days INTEGER, updated_by VARCHAR(191), updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_vault_holds (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191), source VARCHAR(16) NOT NULL DEFAULT 'all', item_id VARCHAR(191), reason TEXT NOT NULL, created_by VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, released_by VARCHAR(191), released_at BIGINT, release_reason TEXT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_vault_items (id VARCHAR(191) PRIMARY KEY, source VARCHAR(16) NOT NULL, source_item_id VARCHAR(191) NOT NULL, owner_id VARCHAR(191) NOT NULL, title TEXT NOT NULL DEFAULT '', participants TEXT NOT NULL DEFAULT '', item_created_at BIGINT NOT NULL DEFAULT 0, snapshot_at BIGINT NOT NULL DEFAULT 0, content_hash VARCHAR(64) NOT NULL DEFAULT '', content_text LONGTEXT NOT NULL, metadata_json LONGTEXT NOT NULL, size_bytes BIGINT NOT NULL DEFAULT 0, state VARCHAR(16) NOT NULL DEFAULT 'indexed', UNIQUE (source, source_item_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_vault_exports (id VARCHAR(191) PRIMARY KEY, created_by VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, criteria_json TEXT NOT NULL DEFAULT '{}', item_count INTEGER NOT NULL DEFAULT 0, manifest_hash VARCHAR(64) NOT NULL DEFAULT '', manifest_json LONGTEXT NOT NULL, download_count INTEGER NOT NULL DEFAULT 0, last_downloaded_at BIGINT, last_downloaded_by VARCHAR(191));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_market_addons (id VARCHAR(191) PRIMARY KEY, manifest_json LONGTEXT NOT NULL, created_by VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_market_installs (id VARCHAR(191) PRIMARY KEY, addon_id VARCHAR(191) NOT NULL, source VARCHAR(16) NOT NULL DEFAULT 'private', enabled INTEGER NOT NULL DEFAULT 1, granted_scopes LONGTEXT NOT NULL DEFAULT '[]', mailbox_ids LONGTEXT NOT NULL DEFAULT '[]', api_key_id VARCHAR(191), token_prefix VARCHAR(32), token_created_at BIGINT, token_revoked_at BIGINT, installed_by VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (addon_id));
--> statement-breakpoint
CREATE INDEX ep_guard_rules_enabled_idx ON ep_guard_rules (enabled, scope);
--> statement-breakpoint
CREATE INDEX ep_guard_incidents_status_idx ON ep_guard_incidents (status, created_at);
--> statement-breakpoint
CREATE INDEX ep_guard_incidents_actor_idx ON ep_guard_incidents (actor_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_guard_incidents_rule_idx ON ep_guard_incidents (rule_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_vault_holds_active_idx ON ep_vault_holds (released_at, user_id, source);
--> statement-breakpoint
CREATE INDEX ep_vault_items_owner_idx ON ep_vault_items (owner_id, source, item_created_at);
--> statement-breakpoint
CREATE INDEX ep_vault_items_created_idx ON ep_vault_items (source, item_created_at);
--> statement-breakpoint
CREATE INDEX ep_vault_exports_created_idx ON ep_vault_exports (created_at);
--> statement-breakpoint
CREATE INDEX ep_market_installs_enabled_idx ON ep_market_installs (enabled, created_at);
--> statement-breakpoint
CREATE INDEX ep_market_installs_key_idx ON ep_market_installs (api_key_id);
