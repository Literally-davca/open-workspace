-- Drive full-text content index + external storage mounts (also created lazily by the modules; external storage is off by default).
CREATE TABLE IF NOT EXISTS ep_drive_text_settings (id VARCHAR(32) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, max_file_bytes BIGINT NOT NULL DEFAULT 16777216, max_text_chars INTEGER NOT NULL DEFAULT 600000, ocr_enabled INTEGER NOT NULL DEFAULT 1, sweep_batch INTEGER NOT NULL DEFAULT 25, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_text_index (item_id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', content_type VARCHAR(255) NOT NULL DEFAULT '', version_key VARCHAR(191) NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT -1, size BIGINT NOT NULL DEFAULT -1, status VARCHAR(16) NOT NULL DEFAULT 'pending', source VARCHAR(64) NOT NULL DEFAULT '', text LONGTEXT NOT NULL, text_norm LONGTEXT NOT NULL, char_count INTEGER NOT NULL DEFAULT 0, error TEXT, indexed_at BIGINT, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_external_storage_settings (id VARCHAR(32) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, allow_user_mounts INTEGER NOT NULL DEFAULT 0, allow_private_endpoints INTEGER NOT NULL DEFAULT 0, max_upload_bytes BIGINT NOT NULL DEFAULT 104857600, max_mounts_per_user INTEGER NOT NULL DEFAULT 10, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_external_mounts (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, created_by VARCHAR(191) NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', kind VARCHAR(16) NOT NULL DEFAULT 's3', visibility VARCHAR(16) NOT NULL DEFAULT 'private', read_only INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, config_json LONGTEXT NOT NULL, secret_encrypted LONGTEXT, last_error TEXT, last_checked_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_drive_text_index_owner_idx ON ep_drive_text_index (owner_id, status);
--> statement-breakpoint
CREATE INDEX ep_drive_text_index_status_idx ON ep_drive_text_index (status, updated_at);
--> statement-breakpoint
CREATE INDEX ep_external_mounts_owner_idx ON ep_external_mounts (owner_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_external_mounts_visibility_idx ON ep_external_mounts (visibility, enabled);
