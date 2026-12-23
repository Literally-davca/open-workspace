-- OpenAutomate module-event outbox: CRM/Warehouse/Tables/Accounting service
-- hooks append here; the minute sweep dispatches to matching flows.
CREATE TABLE IF NOT EXISTS ep_automate_events (id VARCHAR(191) PRIMARY KEY, trigger_type VARCHAR(32) NOT NULL, event VARCHAR(64) NOT NULL, dedupe_key VARCHAR(191) NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', artifact_kind VARCHAR(32) NOT NULL DEFAULT '', artifact_ref_id VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, processed_at BIGINT);
--> statement-breakpoint
CREATE INDEX ep_automate_events_pending_idx ON ep_automate_events (processed_at, created_at);
