-- AI memory (encrypted), assistant preferences, per-source consents, admin policy and content-free audit.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memories (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, content_enc LONGTEXT NOT NULL, kind VARCHAR(32) NOT NULL DEFAULT 'fact', scope VARCHAR(16) NOT NULL DEFAULT 'global', app VARCHAR(32), source VARCHAR(16) NOT NULL DEFAULT 'manual', source_ref VARCHAR(191), sensitivity VARCHAR(16) NOT NULL DEFAULT 'normal', status VARCHAR(16) NOT NULL DEFAULT 'active', expires_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, last_used_at BIGINT);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_assistant_preferences (user_id VARCHAR(191) PRIMARY KEY, assistant_name VARCHAR(64) NOT NULL DEFAULT '', tone VARCHAR(32) NOT NULL DEFAULT 'neutral', length VARCHAR(16) NOT NULL DEFAULT 'balanced', formality INTEGER NOT NULL DEFAULT 50, custom_instructions LONGTEXT NOT NULL, updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_consents (user_id VARCHAR(191) NOT NULL, feature VARCHAR(32) NOT NULL, source VARCHAR(16) NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, PRIMARY KEY (user_id, feature, source));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_policy (id VARCHAR(32) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, allow_auto_extract INTEGER NOT NULL DEFAULT 1, allow_sensitive INTEGER NOT NULL DEFAULT 1, max_memories_per_user INTEGER NOT NULL DEFAULT 500, retention_days INTEGER NOT NULL DEFAULT 0, updated_by VARCHAR(191), updated_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_ai_memory_audit (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, action VARCHAR(48) NOT NULL, memory_id VARCHAR(191), metadata_json LONGTEXT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX ep_ai_memories_user_idx ON ep_ai_memories (user_id, status, scope, app);
--> statement-breakpoint
CREATE INDEX ep_ai_memory_audit_user_idx ON ep_ai_memory_audit (user_id, created_at);
