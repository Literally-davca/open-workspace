-- OpenDashboards: dashboards, widgets, members, per-user e-mail report settings (also created lazily by the module).
CREATE TABLE IF NOT EXISTS ep_dashboards (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', scope VARCHAR(16) NOT NULL DEFAULT 'personal', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_dashboard_widgets (id VARCHAR(191) PRIMARY KEY, dashboard_id VARCHAR(191) NOT NULL, kind VARCHAR(32) NOT NULL, title TEXT NOT NULL DEFAULT '', config_json LONGTEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_dashboard_members (dashboard_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(16) NOT NULL DEFAULT 'viewer', created_at BIGINT NOT NULL, PRIMARY KEY (dashboard_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_dashboard_reports (dashboard_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, frequency VARCHAR(16) NOT NULL DEFAULT 'weekly', hour_utc INTEGER NOT NULL DEFAULT 7, day INTEGER NOT NULL DEFAULT 1, next_run_at BIGINT, last_sent_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (dashboard_id, user_id));
--> statement-breakpoint
CREATE INDEX ep_dashboards_owner_idx ON ep_dashboards (owner_id, updated_at);
--> statement-breakpoint
CREATE INDEX ep_dashboard_widgets_dashboard_idx ON ep_dashboard_widgets (dashboard_id, sort_order);
--> statement-breakpoint
CREATE INDEX ep_dashboard_members_user_idx ON ep_dashboard_members (user_id);
--> statement-breakpoint
CREATE INDEX ep_dashboard_reports_due_idx ON ep_dashboard_reports (enabled, next_run_at);
