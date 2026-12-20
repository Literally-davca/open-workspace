-- Wave 2: OpenSites, OpenMind, OpenSign tables (also created lazily by the modules).
CREATE TABLE IF NOT EXISTS ep_sites (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, slug VARCHAR(191) NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', visibility VARCHAR(191) NOT NULL DEFAULT 'internal', theme_color VARCHAR(191) NOT NULL DEFAULT '#2563eb', published_version_id VARCHAR(191), created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sites_pages (id VARCHAR(191) PRIMARY KEY, site_id VARCHAR(191) NOT NULL, path VARCHAR(191) NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', blocks_json LONGTEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (site_id, path));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sites_members (site_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(191) NOT NULL DEFAULT 'viewer', created_at BIGINT NOT NULL, PRIMARY KEY (site_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sites_versions (id VARCHAR(191) PRIMARY KEY, site_id VARCHAR(191) NOT NULL, version_no INTEGER NOT NULL, snapshot_json LONGTEXT NOT NULL, published_by VARCHAR(191) NOT NULL, note TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, UNIQUE (site_id, version_no));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sites_domains (id VARCHAR(191) PRIMARY KEY, site_id VARCHAR(191) NOT NULL, domain VARCHAR(191) NOT NULL UNIQUE, txt_token VARCHAR(191) NOT NULL, verified_at BIGINT, created_by VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mind_maps (file_id VARCHAR(191) PRIMARY KEY, seq BIGINT NOT NULL DEFAULT 0, doc LONGTEXT NOT NULL, drive_revision BIGINT NOT NULL DEFAULT -1, file_synced_seq BIGINT NOT NULL DEFAULT -1, updated_at BIGINT NOT NULL, updated_by VARCHAR(191));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sign_requests (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', mode VARCHAR(16) NOT NULL DEFAULT 'sequential', status VARCHAR(16) NOT NULL DEFAULT 'pending', source_drive_item_id VARCHAR(191), source_name TEXT NOT NULL DEFAULT '', source_key TEXT NOT NULL, source_sha256 VARCHAR(64) NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, signed_drive_item_id VARCHAR(191), certificate_drive_item_id VARCHAR(191), signed_sha256 VARCHAR(64), origin TEXT NOT NULL DEFAULT '', reminder_days INTEGER NOT NULL DEFAULT 3, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, completed_at BIGINT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sign_signers (id VARCHAR(191) PRIMARY KEY, request_id VARCHAR(191) NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, email VARCHAR(320) NOT NULL, user_id VARCHAR(191), status VARCHAR(16) NOT NULL DEFAULT 'pending', token_hash VARCHAR(64), token_revoked_at BIGINT, code_hash VARCHAR(64), code_expires_at BIGINT, code_attempts INTEGER NOT NULL DEFAULT 0, invited_at BIGINT, last_reminded_at BIGINT, reminder_count INTEGER NOT NULL DEFAULT 0, viewed_at BIGINT, signed_at BIGINT, declined_at BIGINT, decline_reason TEXT, signed_ip VARCHAR(64), signed_ua TEXT, signature_kind VARCHAR(16));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sign_fields (id VARCHAR(191) PRIMARY KEY, request_id VARCHAR(191) NOT NULL, signer_id VARCHAR(191) NOT NULL, type VARCHAR(16) NOT NULL, page INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL, required INTEGER NOT NULL DEFAULT 1, label TEXT NOT NULL DEFAULT '', value_json LONGTEXT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sign_events (id VARCHAR(191) PRIMARY KEY, request_id VARCHAR(191) NOT NULL, seq INTEGER NOT NULL, kind VARCHAR(48) NOT NULL, actor VARCHAR(320) NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', prev_hash VARCHAR(64) NOT NULL, hash VARCHAR(64) NOT NULL, created_at BIGINT NOT NULL, UNIQUE (request_id, seq));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_sign_attempts (id VARCHAR(191) PRIMARY KEY, signer_id VARCHAR(191) NOT NULL, kind VARCHAR(32) NOT NULL, ip VARCHAR(64), created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_sites_owner_idx ON ep_sites (owner_id, updated_at);
--> statement-breakpoint
CREATE INDEX ep_sites_pages_site_idx ON ep_sites_pages (site_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_sites_members_user_idx ON ep_sites_members (user_id);
--> statement-breakpoint
CREATE INDEX ep_sites_versions_site_idx ON ep_sites_versions (site_id, version_no);
--> statement-breakpoint
CREATE INDEX ep_sites_domains_site_idx ON ep_sites_domains (site_id);
--> statement-breakpoint
CREATE INDEX ep_sign_requests_owner_idx ON ep_sign_requests (owner_id, status, created_at);
--> statement-breakpoint
CREATE INDEX ep_sign_signers_request_idx ON ep_sign_signers (request_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_sign_signers_user_idx ON ep_sign_signers (user_id, status);
--> statement-breakpoint
CREATE INDEX ep_sign_signers_token_idx ON ep_sign_signers (token_hash);
--> statement-breakpoint
CREATE INDEX ep_sign_fields_request_idx ON ep_sign_fields (request_id, signer_id);
--> statement-breakpoint
CREATE INDEX ep_sign_attempts_signer_idx ON ep_sign_attempts (signer_id, kind, created_at);
