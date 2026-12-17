-- Public Drive share links (token hash only, optional password, expiry, view/download limits, revocation)
-- and the audit log retention setting.
CREATE TABLE `ep_drive_share_links` (
	`id` varchar(191) NOT NULL,
	`item_id` varchar(191) NOT NULL,
	`owner_id` varchar(191) NOT NULL,
	`token_hash` varchar(191) NOT NULL,
	`label` longtext NOT NULL,
	`permission` varchar(64) NOT NULL DEFAULT 'download',
	`password_hash` varchar(191),
	`expires_at` bigint,
	`max_views` bigint,
	`max_downloads` bigint,
	`view_count` bigint NOT NULL DEFAULT 0,
	`download_count` bigint NOT NULL DEFAULT 0,
	`revoked_at` bigint,
	`last_accessed_at` bigint,
	`created_at` bigint NOT NULL,
	`updated_at` bigint NOT NULL,
	PRIMARY KEY (`id`),
	CONSTRAINT `ep_drive_share_links_item_id_drive_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `drive_items`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `ep_drive_share_links_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ep_drive_share_links_token_idx` ON `ep_drive_share_links` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_links_item_idx` ON `ep_drive_share_links` (`item_id`);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_links_owner_idx` ON `ep_drive_share_links` (`owner_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `ep_drive_share_link_attempts` (
	`id` varchar(191) NOT NULL,
	`link_id` varchar(191) NOT NULL,
	`ip_hash` varchar(191) NOT NULL,
	`attempted_at` bigint NOT NULL,
	PRIMARY KEY (`id`),
	CONSTRAINT `ep_drive_share_link_attempts_link_id_fk` FOREIGN KEY (`link_id`) REFERENCES `ep_drive_share_links`(`id`) ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `ep_drive_share_link_attempts_idx` ON `ep_drive_share_link_attempts` (`link_id`,`ip_hash`,`attempted_at`);
--> statement-breakpoint
ALTER TABLE `app_settings` ADD `audit_retention_days` bigint NOT NULL DEFAULT 365;
