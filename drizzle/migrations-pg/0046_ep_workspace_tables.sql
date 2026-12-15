-- Workspace (ep_*) tables. They were created lazily by route code, so backups listed them
-- while no migration created them (PostgreSQL/MySQL installs lacked them entirely).
-- IF NOT EXISTS: upgraded installs may already have some from the lazy creation.
CREATE TABLE IF NOT EXISTS ep_chat_rooms (id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'space', name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_chat_members (room_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at BIGINT NOT NULL, PRIMARY KEY (room_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_chat_messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, thread_id TEXT, user_id TEXT NOT NULL, author_name TEXT NOT NULL, body TEXT NOT NULL, attachment_url TEXT, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_activity (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, user_id TEXT NOT NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_comments (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, user_id TEXT NOT NULL, author_name TEXT NOT NULL, body TEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_encryption_settings (id TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'off', user_ids TEXT NOT NULL DEFAULT '[]', updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_stars (user_id TEXT NOT NULL, item_id TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (user_id, item_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_drive_versions (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, sha256 TEXT NOT NULL, object_key TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'application/octet-stream', message TEXT NOT NULL DEFAULT 'Saved version', created_by TEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_feature_flags (feature_key TEXT PRIMARY KEY, enabled INTEGER NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_forms (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', fields_json TEXT NOT NULL, accepting_responses INTEGER NOT NULL DEFAULT 1, theme_color TEXT NOT NULL DEFAULT '#7c3aed', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_form_responses (id TEXT PRIMARY KEY, form_id TEXT NOT NULL, respondent_email TEXT, answers_json TEXT NOT NULL, submitted_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_keep_notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT 'default', pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, labels TEXT NOT NULL DEFAULT '[]', reminder_at TEXT, image_key TEXT, trashed_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_groups (id TEXT PRIMARY KEY, domain_id TEXT NOT NULL, local_part TEXT NOT NULL, display_name TEXT, allow_external_senders INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, created_at BIGINT NOT NULL, UNIQUE(domain_id, local_part));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_group_members (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, target_address TEXT NOT NULL, can_send_as INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, UNIQUE(group_id, target_address));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_preferences (user_id TEXT PRIMARY KEY, undo_send_seconds INTEGER NOT NULL DEFAULT 8, reading_pane TEXT NOT NULL DEFAULT 'right', gmail_tabs_enabled INTEGER NOT NULL DEFAULT 1, density TEXT NOT NULL DEFAULT 'comfortable', updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_mail_templates (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '', is_shared INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_oidc_settings (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, provider_name TEXT NOT NULL DEFAULT 'Authentik', issuer TEXT NOT NULL DEFAULT '', client_id TEXT NOT NULL DEFAULT '', client_secret TEXT NOT NULL DEFAULT '', scopes TEXT NOT NULL DEFAULT 'openid email profile groups', admin_group TEXT NOT NULL DEFAULT 'ep-admins', manager_group TEXT NOT NULL DEFAULT 'ep-managers', guest_group TEXT NOT NULL DEFAULT 'ep-guests', auto_provision INTEGER NOT NULL DEFAULT 1, disable_local_login INTEGER NOT NULL DEFAULT 0, allow_unverified_email_link INTEGER NOT NULL DEFAULT 1, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_oidc_identities (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, subject TEXT NOT NULL, email TEXT, workspace_role TEXT NOT NULL DEFAULT 'user', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE(provider, subject));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_scan_settings (id VARCHAR(64) PRIMARY KEY, level VARCHAR(16) NOT NULL DEFAULT 'mild', action VARCHAR(16) NOT NULL DEFAULT 'quarantine', malware_bazaar INTEGER NOT NULL DEFAULT 1, hash_blocklist TEXT, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_scan_results (id VARCHAR(64) PRIMARY KEY, source VARCHAR(32) NOT NULL, source_id VARCHAR(191), owner_id VARCHAR(191), filename VARCHAR(512) NOT NULL, sha256 VARCHAR(64) NOT NULL, size BIGINT NOT NULL DEFAULT 0, verdict VARCHAR(16) NOT NULL, level VARCHAR(16) NOT NULL, engine VARCHAR(64) NOT NULL, detail TEXT, action_taken VARCHAR(16) NOT NULL DEFAULT 'none', quarantine_state VARCHAR(16) NOT NULL DEFAULT 'none', created_at BIGINT NOT NULL, released_at BIGINT, released_by VARCHAR(191));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_contacts (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', labels TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_drives (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, quota_bytes BIGINT, created_by TEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_shared_drive_members (drive_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'editor', added_at BIGINT NOT NULL, PRIMARY KEY (drive_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_lists (id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, name VARCHAR(80) NOT NULL, created_at BIGINT NOT NULL, UNIQUE (user_id, name));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_tasks (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, list_name TEXT NOT NULL DEFAULT 'My Tasks', title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', due_date TEXT, completed INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, subtasks TEXT, source_url TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_team_calendars (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#1a73e8', is_team INTEGER NOT NULL DEFAULT 0, owner_id TEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_team_calendar_members (calendar_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'read', PRIMARY KEY (calendar_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_thread_assignments (thread_id TEXT PRIMARY KEY, assignee_user_id TEXT, status TEXT NOT NULL DEFAULT 'open', updated_by TEXT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_user_quotas (user_id TEXT PRIMARY KEY, quota_bytes BIGINT, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_workspace_templates (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL, is_shared INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
