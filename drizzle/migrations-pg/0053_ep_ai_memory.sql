-- AI memory (encrypted), assistant preferences, per-source consents, admin policy and content-free audit.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memories (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content_enc TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'fact', scope TEXT NOT NULL DEFAULT 'global', app TEXT, source TEXT NOT NULL DEFAULT 'manual', source_ref TEXT, sensitivity TEXT NOT NULL DEFAULT 'normal', status TEXT NOT NULL DEFAULT 'active', expires_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, last_used_at BIGINT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_assistant_preferences (user_id TEXT PRIMARY KEY, assistant_name TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT 'neutral', length TEXT NOT NULL DEFAULT 'balanced', formality INTEGER NOT NULL DEFAULT 50, custom_instructions TEXT NOT NULL DEFAULT '', updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_consents (user_id TEXT NOT NULL, feature TEXT NOT NULL, source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, PRIMARY KEY (user_id, feature, source));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_policy (id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, allow_auto_extract INTEGER NOT NULL DEFAULT 1, allow_sensitive INTEGER NOT NULL DEFAULT 1, max_memories_per_user INTEGER NOT NULL DEFAULT 500, retention_days INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_audit (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, action TEXT NOT NULL, memory_id TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_ai_memories_user_idx ON ep_ai_memories (user_id, status, scope, app);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_ai_memory_audit_user_idx ON ep_ai_memory_audit (user_id, created_at);
