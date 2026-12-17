-- Drive file versions for every file type: named/keep-forever versions, admin and
-- per-user version limits, and per-user labels (tags) for bulk actions.
--> statement-breakpoint
ALTER TABLE ep_drive_versions ADD COLUMN name TEXT;
--> statement-breakpoint
ALTER TABLE ep_drive_versions ADD COLUMN keep_forever INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_version_settings (id VARCHAR(191) PRIMARY KEY, max_versions INTEGER NOT NULL DEFAULT 100, max_age_days INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_version_user_settings (user_id VARCHAR(191) PRIMARY KEY, max_versions INTEGER, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_labels (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, color VARCHAR(191) NOT NULL DEFAULT 'gray', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_label_items (label_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (label_id, item_id));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_drive_versions_item_idx ON ep_drive_versions (item_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_drive_labels_owner_idx ON ep_drive_labels (owner_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_drive_label_items_item_idx ON ep_drive_label_items (item_id);
