-- AI memory producers: per-source extraction cursor/baseline and processed-item dedupe (mail + documents).
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_extraction_state (user_id TEXT NOT NULL, source TEXT NOT NULL, cursor_at BIGINT NOT NULL DEFAULT 0, last_run_at BIGINT, last_status TEXT, processed_total BIGINT NOT NULL DEFAULT 0, stored_total BIGINT NOT NULL DEFAULT 0, proposed_total BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, PRIMARY KEY (user_id, source));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_extraction_seen (user_id TEXT NOT NULL, source TEXT NOT NULL, source_ref TEXT NOT NULL, version_key TEXT NOT NULL DEFAULT '', processed_at BIGINT NOT NULL, PRIMARY KEY (user_id, source, source_ref));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_ai_memory_extraction_seen_idx ON ep_ai_memory_extraction_seen (processed_at);
