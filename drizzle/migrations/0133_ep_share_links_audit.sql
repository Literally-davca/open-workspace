-- Public Drive share links (token hash only, optional password, expiry, view/download limits, revocation)
-- and the audit log retention setting.
CREATE TABLE `ep_drive_share_links` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`permission` text DEFAULT 'download' NOT NULL,
	`password_hash` text,
	`expires_at` integer,
	`max_views` integer,
	`max_downloads` integer,
	`view_count` integer DEFAULT 0 NOT NULL,
	`download_count` integer DEFAULT 0 NOT NULL,
	`revoked_at` integer,
	`last_accessed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `drive_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ep_drive_share_links_token_idx` ON `ep_drive_share_links` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_links_item_idx` ON `ep_drive_share_links` (`item_id`);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_links_owner_idx` ON `ep_drive_share_links` (`owner_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `ep_drive_share_link_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`link_id` text NOT NULL,
	`ip_hash` text NOT NULL,
	`attempted_at` integer NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `ep_drive_share_links`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_link_attempts_idx` ON `ep_drive_share_link_attempts` (`link_id`,`ip_hash`,`attempted_at`);
--> statement-breakpoint
ALTER TABLE `app_settings` ADD `audit_retention_days` integer NOT NULL DEFAULT 365;
