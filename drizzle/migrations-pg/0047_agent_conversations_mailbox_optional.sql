-- The AI assistant works without the Mail app: a chat with no mailbox selected stores mailbox_id NULL.
-- See the SQLite twin 0123.
ALTER TABLE "agent_conversations" ALTER COLUMN "mailbox_id" DROP NOT NULL;
