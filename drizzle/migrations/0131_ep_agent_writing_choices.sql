-- Assistant writing style (cs/en profiles, per-recipient rules) and interactive choices with audit.
CREATE TABLE IF NOT EXISTS ep_agent_writing_profiles (user_id VARCHAR(191) NOT NULL, language VARCHAR(8) NOT NULL, profile_text TEXT NOT NULL DEFAULT '', learn_consent INTEGER NOT NULL DEFAULT 0, sample_count INTEGER NOT NULL DEFAULT 0, learned_at BIGINT, updated_at BIGINT NOT NULL, PRIMARY KEY (user_id, language));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_agent_recipient_rules (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, recipient VARCHAR(320) NOT NULL, address_form VARCHAR(16) NOT NULL DEFAULT 'neutral', greeting TEXT NOT NULL DEFAULT '', sign_off TEXT NOT NULL DEFAULT '', formality_shift INTEGER NOT NULL DEFAULT 0, language VARCHAR(8), notes TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (user_id, recipient));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_agent_choices (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, conversation_id VARCHAR(191), kind VARCHAR(16) NOT NULL DEFAULT 'options', purpose VARCHAR(16) NOT NULL DEFAULT 'general', title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', options_json TEXT NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', answer_option_id VARCHAR(191), answered_at BIGINT, expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_agent_choice_audit (id VARCHAR(191) PRIMARY KEY, choice_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, event VARCHAR(32) NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}', created_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_agent_recipient_rules_user_idx ON ep_agent_recipient_rules (user_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_agent_choices_user_idx ON ep_agent_choices (user_id, status, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_agent_choices_conversation_idx ON ep_agent_choices (conversation_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_agent_choice_audit_choice_idx ON ep_agent_choice_audit (choice_id, created_at);
