-- Workspace (ep_*) tables. They were created lazily by route code, so backups listed them
-- while no migration created them (PostgreSQL/MySQL installs lacked them entirely).
-- IF NOT EXISTS: upgraded installs may already have some from the lazy creation.
CREATE TABLE IF NOT EXISTS ep_chat_rooms (id VARCHAR(191) PRIMARY KEY, kind VARCHAR(191) NOT NULL DEFAULT 'space', name LONGTEXT NOT NULL, description VARCHAR(191) NOT NULL DEFAULT '', created_by LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_chat_members (room_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, joined_at BIGINT NOT NULL, PRIMARY KEY (room_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_chat_messages (id VARCHAR(191) PRIMARY KEY, room_id LONGTEXT NOT NULL, thread_id LONGTEXT, user_id LONGTEXT NOT NULL, author_name LONGTEXT NOT NULL, body LONGTEXT NOT NULL, attachment_url LONGTEXT, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_activity (id VARCHAR(191) PRIMARY KEY, item_id LONGTEXT NOT NULL, user_id LONGTEXT NOT NULL, actor_name LONGTEXT NOT NULL, action LONGTEXT NOT NULL, detail VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_comments (id VARCHAR(191) PRIMARY KEY, item_id LONGTEXT NOT NULL, user_id LONGTEXT NOT NULL, author_name LONGTEXT NOT NULL, body LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_encryption_settings (id VARCHAR(191) PRIMARY KEY, mode VARCHAR(191) NOT NULL DEFAULT 'off', user_ids VARCHAR(191) NOT NULL DEFAULT '[]', updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_stars (user_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (user_id, item_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_versions (id VARCHAR(191) PRIMARY KEY, item_id LONGTEXT NOT NULL, sha256 LONGTEXT NOT NULL, object_key LONGTEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, content_type VARCHAR(191) NOT NULL DEFAULT 'application/octet-stream', message VARCHAR(191) NOT NULL DEFAULT 'Saved version', created_by LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_feature_flags (feature_key VARCHAR(191) PRIMARY KEY, enabled INTEGER NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_forms (id VARCHAR(191) PRIMARY KEY, owner_id LONGTEXT NOT NULL, title LONGTEXT NOT NULL, description VARCHAR(191) NOT NULL DEFAULT '', fields_json LONGTEXT NOT NULL, accepting_responses INTEGER NOT NULL DEFAULT 1, theme_color VARCHAR(191) NOT NULL DEFAULT '#7c3aed', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_form_responses (id VARCHAR(191) PRIMARY KEY, form_id LONGTEXT NOT NULL, respondent_email LONGTEXT, answers_json LONGTEXT NOT NULL, submitted_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_keep_notes (id VARCHAR(191) PRIMARY KEY, user_id LONGTEXT NOT NULL, title VARCHAR(191) NOT NULL DEFAULT '', content VARCHAR(191) NOT NULL DEFAULT '', color VARCHAR(191) NOT NULL DEFAULT 'default', pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, labels VARCHAR(191) NOT NULL DEFAULT '[]', reminder_at LONGTEXT, image_key LONGTEXT, trashed_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_groups (id VARCHAR(191) PRIMARY KEY, domain_id VARCHAR(191) NOT NULL, local_part VARCHAR(191) NOT NULL, display_name LONGTEXT, allow_external_senders INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL, UNIQUE(domain_id, local_part));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_group_members (id VARCHAR(191) PRIMARY KEY, group_id VARCHAR(191) NOT NULL, target_address VARCHAR(191) NOT NULL, can_send_as INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, UNIQUE(group_id, target_address));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_preferences (user_id VARCHAR(191) PRIMARY KEY, undo_send_seconds INTEGER NOT NULL DEFAULT 8, reading_pane VARCHAR(191) NOT NULL DEFAULT 'right', gmail_tabs_enabled INTEGER NOT NULL DEFAULT 1, density VARCHAR(191) NOT NULL DEFAULT 'comfortable', updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_templates (id VARCHAR(191) PRIMARY KEY, user_id LONGTEXT NOT NULL, name LONGTEXT NOT NULL, subject VARCHAR(191) NOT NULL DEFAULT '', body_html VARCHAR(191) NOT NULL DEFAULT '', is_shared INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_oidc_settings (id VARCHAR(191) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, provider_name VARCHAR(191) NOT NULL DEFAULT 'Authentik', issuer VARCHAR(191) NOT NULL DEFAULT '', client_id VARCHAR(191) NOT NULL DEFAULT '', client_secret VARCHAR(191) NOT NULL DEFAULT '', scopes VARCHAR(191) NOT NULL DEFAULT 'openid email profile groups', admin_group VARCHAR(191) NOT NULL DEFAULT 'ep-admins', manager_group VARCHAR(191) NOT NULL DEFAULT 'ep-managers', guest_group VARCHAR(191) NOT NULL DEFAULT 'ep-guests', auto_provision INTEGER NOT NULL DEFAULT 1, disable_local_login INTEGER NOT NULL DEFAULT 0, allow_unverified_email_link INTEGER NOT NULL DEFAULT 1, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_oidc_identities (id VARCHAR(191) PRIMARY KEY, user_id LONGTEXT NOT NULL, provider VARCHAR(191) NOT NULL, subject VARCHAR(191) NOT NULL, email LONGTEXT, workspace_role VARCHAR(191) NOT NULL DEFAULT 'user', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE(provider, subject));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_scan_settings (id VARCHAR(64) PRIMARY KEY, level VARCHAR(16) NOT NULL DEFAULT 'mild', action VARCHAR(16) NOT NULL DEFAULT 'quarantine', malware_bazaar INTEGER NOT NULL DEFAULT 1, hash_blocklist LONGTEXT, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_scan_results (id VARCHAR(64) PRIMARY KEY, source VARCHAR(32) NOT NULL, source_id VARCHAR(191), owner_id VARCHAR(191), filename VARCHAR(512) NOT NULL, sha256 VARCHAR(64) NOT NULL, size BIGINT NOT NULL DEFAULT 0, verdict VARCHAR(16) NOT NULL, level VARCHAR(16) NOT NULL, engine VARCHAR(64) NOT NULL, detail LONGTEXT, action_taken VARCHAR(16) NOT NULL DEFAULT 'none', quarantine_state VARCHAR(16) NOT NULL DEFAULT 'none', created_at BIGINT NOT NULL, released_at BIGINT, released_by VARCHAR(191));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_contacts (id VARCHAR(191) PRIMARY KEY, name LONGTEXT NOT NULL, email LONGTEXT NOT NULL, phone VARCHAR(191) NOT NULL DEFAULT '', company VARCHAR(191) NOT NULL DEFAULT '', labels VARCHAR(191) NOT NULL DEFAULT '[]', created_by LONGTEXT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_drives (id VARCHAR(191) PRIMARY KEY, name LONGTEXT NOT NULL, description LONGTEXT, quota_bytes BIGINT, created_by LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_drive_members (drive_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(191) NOT NULL DEFAULT 'editor', added_at BIGINT NOT NULL, PRIMARY KEY (drive_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_lists (id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, name VARCHAR(80) NOT NULL, created_at BIGINT NOT NULL, UNIQUE (user_id, name));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tasks (id VARCHAR(191) PRIMARY KEY, user_id LONGTEXT NOT NULL, list_name VARCHAR(191) NOT NULL DEFAULT 'My Tasks', title LONGTEXT NOT NULL, notes VARCHAR(191) NOT NULL DEFAULT '', due_date LONGTEXT, completed INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, subtasks LONGTEXT, source_url LONGTEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_team_calendars (id VARCHAR(191) PRIMARY KEY, name LONGTEXT NOT NULL, color VARCHAR(191) NOT NULL DEFAULT '#1a73e8', is_team INTEGER NOT NULL DEFAULT 0, owner_id LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_team_calendar_members (calendar_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(191) NOT NULL DEFAULT 'read', PRIMARY KEY (calendar_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_thread_assignments (thread_id VARCHAR(191) PRIMARY KEY, assignee_user_id LONGTEXT, status VARCHAR(191) NOT NULL DEFAULT 'open', updated_by LONGTEXT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_user_quotas (user_id VARCHAR(191) PRIMARY KEY, quota_bytes BIGINT, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id VARCHAR(191) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_workspace_templates (id VARCHAR(191) PRIMARY KEY, kind LONGTEXT NOT NULL, name LONGTEXT NOT NULL, description VARCHAR(191) NOT NULL DEFAULT '', content VARCHAR(191) NOT NULL DEFAULT '', owner_id LONGTEXT NOT NULL, is_shared INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
