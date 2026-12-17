-- Workspace document templates (Docs/Sheets/Slides): formalises the table the templates API
-- created lazily, so fresh installs and backups see it from the start. Existing rows are kept.
CREATE TABLE IF NOT EXISTS ep_workspace_templates (id VARCHAR(191) PRIMARY KEY, kind VARCHAR(16) NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', owner_id VARCHAR(191) NOT NULL, is_shared INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_workspace_templates_owner_idx ON ep_workspace_templates (owner_id, kind, updated_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_workspace_templates_shared_idx ON ep_workspace_templates (is_shared, kind, updated_at);
--> statement-breakpoint
-- Administrator-enforced two-factor authentication (mode, grace days, enforcement start).
ALTER TABLE app_settings ADD COLUMN mfa_enforcement TEXT NOT NULL DEFAULT 'off';
--> statement-breakpoint
ALTER TABLE app_settings ADD COLUMN mfa_grace_days INTEGER NOT NULL DEFAULT 14;
--> statement-breakpoint
ALTER TABLE app_settings ADD COLUMN mfa_enforced_since INTEGER;
