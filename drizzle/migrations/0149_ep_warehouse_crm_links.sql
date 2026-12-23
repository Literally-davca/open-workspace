-- Optional CRM <-> Warehouse link seam (patch46): a warehouse item may point
-- at a CRM company/deal by id only. No CRM data is copied; either module
-- keeps working with the other disabled.
CREATE TABLE IF NOT EXISTS ep_warehouse_crm_links ( id VARCHAR(191) PRIMARY KEY, item_id VARCHAR(191) NOT NULL, crm_entity_type VARCHAR(16) NOT NULL, crm_entity_id VARCHAR(191) NOT NULL, created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, UNIQUE (item_id, crm_entity_type, crm_entity_id) );
--> statement-breakpoint
CREATE INDEX ep_warehouse_crm_links_item_idx ON ep_warehouse_crm_links (item_id);
--> statement-breakpoint
CREATE INDEX ep_warehouse_crm_links_crm_idx ON ep_warehouse_crm_links (crm_entity_type, crm_entity_id);
