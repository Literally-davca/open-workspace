-- Planner for OpenTasks: plans with members, kanban buckets, labels, per-user My Day
-- and flagged-mail task links. Planner fields live in side tables instead of new
-- ep_tasks columns, so this stays CREATE TABLE IF NOT EXISTS in every dialect and
-- the lazy creation in planner-server.ts can run before or after the migration.
CREATE TABLE IF NOT EXISTS ep_task_plans (id VARCHAR(191) PRIMARY KEY, name VARCHAR(120) NOT NULL, color VARCHAR(32) NOT NULL DEFAULT 'blue', icon VARCHAR(32) NOT NULL DEFAULT 'board', owner_id VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_plan_members (plan_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(16) NOT NULL DEFAULT 'member', added_at BIGINT NOT NULL, PRIMARY KEY (plan_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_buckets (id VARCHAR(191) PRIMARY KEY, plan_id VARCHAR(191) NOT NULL, name VARCHAR(80) NOT NULL, position BIGINT NOT NULL DEFAULT 0, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_labels (id VARCHAR(191) PRIMARY KEY, plan_id VARCHAR(191) NOT NULL, name VARCHAR(60) NOT NULL, color VARCHAR(32) NOT NULL DEFAULT 'blue', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_planner (task_id VARCHAR(191) PRIMARY KEY, plan_id VARCHAR(191), bucket_id VARCHAR(191), priority VARCHAR(16) NOT NULL DEFAULT 'normal', label_ids TEXT, position BIGINT NOT NULL DEFAULT 0, mail_thread_key VARCHAR(255), mail_message_id VARCHAR(191), updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_my_day (user_id VARCHAR(191) NOT NULL, task_id VARCHAR(191) NOT NULL, day VARCHAR(10) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (user_id, task_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_task_mail_links (user_id VARCHAR(191) NOT NULL, thread_key VARCHAR(255) NOT NULL, task_id VARCHAR(191) NOT NULL, message_id VARCHAR(191) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (user_id, thread_key));
--> statement-breakpoint
CREATE INDEX ep_task_plan_members_user_idx ON ep_task_plan_members (user_id);
--> statement-breakpoint
CREATE INDEX ep_task_buckets_plan_idx ON ep_task_buckets (plan_id, position);
--> statement-breakpoint
CREATE INDEX ep_task_labels_plan_idx ON ep_task_labels (plan_id);
--> statement-breakpoint
CREATE INDEX ep_task_planner_plan_idx ON ep_task_planner (plan_id, bucket_id, position);
--> statement-breakpoint
CREATE INDEX ep_task_mail_links_task_idx ON ep_task_mail_links (task_id);
