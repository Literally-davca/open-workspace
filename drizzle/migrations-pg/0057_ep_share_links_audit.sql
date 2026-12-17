-- Public Drive share links (token hash only, optional password, expiry, view/download limits, revocation)
-- and the audit log retention setting.
CREATE TABLE "ep_drive_share_links" (
	"id" text PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"permission" text DEFAULT 'download' NOT NULL,
	"password_hash" text,
	"expires_at" bigint,
	"max_views" bigint,
	"max_downloads" bigint,
	"view_count" bigint DEFAULT 0 NOT NULL,
	"download_count" bigint DEFAULT 0 NOT NULL,
	"revoked_at" bigint,
	"last_accessed_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "ep_drive_share_links_item_id_drive_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "drive_items"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "ep_drive_share_links_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ep_drive_share_links_token_idx" ON "ep_drive_share_links" ("token_hash");
--> statement-breakpoint
CREATE INDEX "ep_drive_share_links_item_idx" ON "ep_drive_share_links" ("item_id");
--> statement-breakpoint
CREATE INDEX "ep_drive_share_links_owner_idx" ON "ep_drive_share_links" ("owner_id","created_at");
--> statement-breakpoint
CREATE TABLE "ep_drive_share_link_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"link_id" text NOT NULL,
	"ip_hash" text NOT NULL,
	"attempted_at" bigint NOT NULL,
	CONSTRAINT "ep_drive_share_link_attempts_link_id_fk" FOREIGN KEY ("link_id") REFERENCES "ep_drive_share_links"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX "ep_drive_share_link_attempts_idx" ON "ep_drive_share_link_attempts" ("link_id","ip_hash","attempted_at");
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "audit_retention_days" bigint NOT NULL DEFAULT 365;
