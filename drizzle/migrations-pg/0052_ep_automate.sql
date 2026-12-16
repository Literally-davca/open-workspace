-- OpenAutomate flows, shares, runs, approvals and the artifact ledger (loop prevention).
CREATE TABLE IF NOT EXISTS ep_automate_flows (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0, definition_json TEXT NOT NULL, trigger_type TEXT NOT NULL DEFAULT 'manual', webhook_token_hash TEXT, last_run_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_flow_shares (flow_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'view', created_at BIGINT NOT NULL, PRIMARY KEY (flow_id, user_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_runs (id TEXT PRIMARY KEY, flow_id TEXT NOT NULL, owner_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'running', trigger_type TEXT NOT NULL, trigger_key TEXT NOT NULL, trigger_json TEXT NOT NULL DEFAULT '{}', context_json TEXT NOT NULL DEFAULT '{}', steps_json TEXT NOT NULL DEFAULT '[]', next_index INTEGER NOT NULL DEFAULT 0, depth INTEGER NOT NULL DEFAULT 0, chain_json TEXT NOT NULL DEFAULT '[]', error TEXT, started_at BIGINT NOT NULL, finished_at BIGINT, created_at BIGINT NOT NULL, UNIQUE (flow_id, trigger_key));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_approvals (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, flow_id TEXT NOT NULL, step_id TEXT NOT NULL, approver_id TEXT NOT NULL, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT, decided_at BIGINT, note TEXT, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_automate_artifacts (kind TEXT NOT NULL, ref_id TEXT NOT NULL, flow_id TEXT NOT NULL, chain_json TEXT NOT NULL DEFAULT '[]', created_at BIGINT NOT NULL, PRIMARY KEY (kind, ref_id));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_automate_flows_owner_idx ON ep_automate_flows (owner_id, enabled, trigger_type);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_automate_runs_flow_idx ON ep_automate_runs (flow_id, started_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_automate_runs_owner_idx ON ep_automate_runs (owner_id, started_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_automate_approvals_pending_idx ON ep_automate_approvals (status, approver_id);
