-- Phase 1 platform tables: central module access matrix, per-user Apps Menu layout,
-- assistant tool policies, per-user BYO AI providers, and workspace/user UI preferences.
CREATE TABLE IF NOT EXISTS ep_module_access ( id VARCHAR(191) PRIMARY KEY, module_id VARCHAR(64) NOT NULL, subject_type VARCHAR(16) NOT NULL, subject_id VARCHAR(191) NOT NULL, level VARCHAR(16) NOT NULL DEFAULT 'none', updated_at BIGINT NOT NULL, UNIQUE (module_id, subject_type, subject_id) );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_user_apps_menu ( user_id VARCHAR(191) PRIMARY KEY, layout_json TEXT NOT NULL, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_assistant_tool_policies ( id VARCHAR(191) PRIMARY KEY, target_type VARCHAR(16) NOT NULL, target_id VARCHAR(191) NOT NULL, subject_type VARCHAR(16) NOT NULL, subject_id VARCHAR(191) NOT NULL, access VARCHAR(16) NOT NULL DEFAULT 'read', confirm_mode VARCHAR(16) NOT NULL DEFAULT 'always', updated_at BIGINT NOT NULL, UNIQUE (target_type, target_id, subject_type, subject_id) );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_user_ai_providers ( user_id VARCHAR(191) PRIMARY KEY, preset VARCHAR(32) NOT NULL, base_url TEXT NOT NULL DEFAULT '', api_key_enc TEXT NOT NULL DEFAULT '', model VARCHAR(191) NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_workspace_preferences ( scope VARCHAR(191) NOT NULL, pref_key VARCHAR(128) NOT NULL, value_json TEXT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (scope, pref_key) );
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_module_access_module_idx ON ep_module_access (module_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_module_access_subject_idx ON ep_module_access (subject_type, subject_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_assistant_tool_policies_target_idx ON ep_assistant_tool_policies (target_type, target_id);
