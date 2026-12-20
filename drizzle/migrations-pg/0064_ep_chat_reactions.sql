-- Chat message reactions (also created lazily by the chat module).
-- Threads reuse ep_chat_messages.thread_id; snooze/scheduled send reuse
-- messages.snoozed_until and outbound_jobs.scheduled_at, so no new mail tables.
CREATE TABLE IF NOT EXISTS ep_chat_reactions (message_id VARCHAR(191) NOT NULL, user_id VARCHAR(191) NOT NULL, user_name TEXT NOT NULL DEFAULT '', emoji VARCHAR(64) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (message_id, user_id, emoji));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_chat_reactions_message_idx ON ep_chat_reactions (message_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_chat_messages_thread_idx ON ep_chat_messages (thread_id, created_at);
