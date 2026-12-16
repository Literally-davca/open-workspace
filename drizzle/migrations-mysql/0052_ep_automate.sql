-- OpenAutomate flows, shares, runs, approvals and the artifact ledger (loop prevention).
CREATE TABLE IF NOT EXISTS ep_automate_flows (id VARCHAR(191) PRIMARY KEY, owner_id VARCHAR(191) NOT NULL, name LONGTEXT NOT NULL, description LONGTEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, definition_json LONGTEXT NOT NULL, trigger_type VARCHAR(32) NOT NULL DEFAULT 'manual', webhook_token_hash VARCHAR(128), last_run_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_flow_shares (flow_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, role VARCHAR(16) NOT NULL DEFAULT 'view', created_at BIGINT NOT NULL, PRIMARY KEY (flow_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_runs (id VARCHAR(191) PRIMARY KEY, flow_id VARCHAR(191) NOT NULL, owner_id VARCHAR(191) NOT NULL, status VARCHAR(32) NOT NULL DEFAULT 'running', trigger_type VARCHAR(32) NOT NULL, trigger_key VARCHAR(191) NOT NULL, trigger_json LONGTEXT NOT NULL, context_json LONGTEXT NOT NULL, steps_json LONGTEXT NOT NULL, next_index INTEGER NOT NULL DEFAULT 0, depth INTEGER NOT NULL DEFAULT 0, chain_json LONGTEXT NOT NULL, error LONGTEXT, started_at BIGINT NOT NULL, finished_at BIGINT, created_at BIGINT NOT NULL, UNIQUE (flow_id, trigger_key));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_approvals (id VARCHAR(191) PRIMARY KEY, run_id VARCHAR(191) NOT NULL, flow_id VARCHAR(191) NOT NULL, step_id VARCHAR(191) NOT NULL, approver_id VARCHAR(191) NOT NULL, title LONGTEXT NOT NULL, details LONGTEXT NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', decided_by VARCHAR(191), decided_at BIGINT, note LONGTEXT, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_artifacts (kind VARCHAR(32) NOT NULL, ref_id VARCHAR(191) NOT NULL, flow_id VARCHAR(191) NOT NULL, chain_json LONGTEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (kind, ref_id));
--> statement-breakpoint
CREATE INDEX ep_automate_flows_owner_idx ON ep_automate_flows (owner_id, enabled, trigger_type);
--> statement-breakpoint
CREATE INDEX ep_automate_runs_flow_idx ON ep_automate_runs (flow_id, started_at);
--> statement-breakpoint
CREATE INDEX ep_automate_runs_owner_idx ON ep_automate_runs (owner_id, started_at);
--> statement-breakpoint
CREATE INDEX ep_automate_approvals_pending_idx ON ep_automate_approvals (status, approver_id);
