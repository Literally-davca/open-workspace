-- Pending account merges: an admin deletes an account and hands its data to another account.
-- The move itself runs when the 30-day restore window ends (or immediately, on explicit
-- confirmation), so restoring the source account also cancels the merge. The row stays after
-- completion as the merge report.
CREATE TABLE IF NOT EXISTS ep_account_merges (id VARCHAR(191) PRIMARY KEY, source_user_id VARCHAR(191) NOT NULL, target_user_id VARCHAR(191) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'pending', report_json TEXT, created_by VARCHAR(191), created_at BIGINT NOT NULL, completed_at BIGINT);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_account_merges_source_idx ON ep_account_merges (source_user_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_account_merges_target_idx ON ep_account_merges (target_user_id, status);
