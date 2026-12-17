-- Drive listing indexes: folder views filter by parent alone (a shared folder is not the
-- viewer's, so the owner+parent index cannot serve them), and Recent / My Drive / Trash /
-- search order one owner's rows by modification or trash time. Without these, folder
-- listings scanned the whole table and the ordered views sorted every row the owner has.
CREATE INDEX IF NOT EXISTS drive_items_parent_idx ON drive_items (parent_id, trashed_at, updated_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS drive_items_owner_updated_idx ON drive_items (owner_id, trashed_at, updated_at);
--> statement-breakpoint
-- "Shared with me", newest share first; covering so the share side needs no row lookups.
CREATE INDEX IF NOT EXISTS drive_shares_user_created_idx ON drive_shares (user_id, created_at, item_id, role);
--> statement-breakpoint
-- Starred, newest star first, paged.
CREATE INDEX IF NOT EXISTS ep_drive_stars_user_created_idx ON ep_drive_stars (user_id, created_at);
