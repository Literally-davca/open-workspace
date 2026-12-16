-- The AI assistant works without the Mail app: a chat with no mailbox selected stores mailbox_id NULL.
-- SQLite cannot drop NOT NULL in place, so the table is rebuilt. The rebuild runs inside the migration
-- transaction with foreign keys on, where DROP TABLE would cascade into agent_chat_messages, so the
-- messages are parked in a backup table first and restored after the rename.
CREATE TABLE `__agent_chat_messages_backup` AS SELECT * FROM `agent_chat_messages`;
--> statement-breakpoint
CREATE TABLE `__new_agent_conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
	`mailbox_id` text REFERENCES `mailboxes`(`id`) ON DELETE cascade,
	`title` text NOT NULL DEFAULT 'New conversation',
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_agent_conversations` (`id`, `user_id`, `mailbox_id`, `title`, `created_at`, `updated_at`) SELECT `id`, `user_id`, `mailbox_id`, `title`, `created_at`, `updated_at` FROM `agent_conversations`;
--> statement-breakpoint
DROP TABLE `agent_conversations`;
--> statement-breakpoint
ALTER TABLE `__new_agent_conversations` RENAME TO `agent_conversations`;
--> statement-breakpoint
CREATE INDEX `agent_conversations_owner_idx` ON `agent_conversations` (`user_id`, `mailbox_id`, `updated_at`);
--> statement-breakpoint
CREATE INDEX `agent_conversations_mailbox_idx` ON `agent_conversations` (`mailbox_id`);
--> statement-breakpoint
INSERT INTO `agent_chat_messages` (`id`, `conversation_id`, `role`, `content`, `tool_name`, `created_at`) SELECT `id`, `conversation_id`, `role`, `content`, `tool_name`, `created_at` FROM `__agent_chat_messages_backup`;
--> statement-breakpoint
DROP TABLE `__agent_chat_messages_backup`;
