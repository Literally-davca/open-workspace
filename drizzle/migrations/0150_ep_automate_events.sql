-- OpenAutomate module-event outbox: CRM/Warehouse/Tables/Accounting service
-- hooks append here; the minute sweep dispatches to matching flows.
CREATE TABLE IF NOT EXISTS ep_automate_events (id TEXT PRIMARY KEY, trigger_type TEXT NOT NULL, event TEXT NOT NULL, dedupe_key TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', artifact_kind TEXT NOT NULL DEFAULT '', artifact_ref_id TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, processed_at BIGINT);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_automate_events_pending_idx ON ep_automate_events (processed_at, created_at);
