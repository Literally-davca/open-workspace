-- OpenSites custom HTML/CSS: site-wide CSS, per-page HTML source + CSS
-- (also added lazily by ensureSitesTables; values are sanitized in code).
ALTER TABLE ep_sites ADD COLUMN custom_css LONGTEXT;
--> statement-breakpoint
ALTER TABLE ep_sites_pages ADD COLUMN custom_html LONGTEXT;
--> statement-breakpoint
ALTER TABLE ep_sites_pages ADD COLUMN custom_css LONGTEXT;
