-- OpenWarehouse: warehouses, locations, items, stock, movement ledger, transfers, stocktakes, members (also created lazily by the module).
CREATE TABLE IF NOT EXISTS ep_warehouse_warehouses ( id VARCHAR(191) PRIMARY KEY, code VARCHAR(64) NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_locations ( id VARCHAR(191) PRIMARY KEY, warehouse_id VARCHAR(191) NOT NULL, code VARCHAR(64) NOT NULL, name TEXT NOT NULL DEFAULT '', zone VARCHAR(64) NOT NULL DEFAULT '', rack VARCHAR(64) NOT NULL DEFAULT '', shelf VARCHAR(64) NOT NULL DEFAULT '', bin VARCHAR(64) NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (warehouse_id, code) );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_items ( id VARCHAR(191) PRIMARY KEY, sku VARCHAR(64) NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', ean VARCHAR(13) UNIQUE, barcode VARCHAR(64) NOT NULL DEFAULT '', unit VARCHAR(16) NOT NULL DEFAULT 'pcs', min_stock_milli BIGINT NOT NULL DEFAULT 0, price_cents BIGINT, currency VARCHAR(3) NOT NULL DEFAULT 'CZK', track_batch INTEGER NOT NULL DEFAULT 0, external_ref TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_stock ( item_id VARCHAR(191) NOT NULL, warehouse_id VARCHAR(191) NOT NULL, location_id VARCHAR(191) NOT NULL DEFAULT '', batch VARCHAR(64) NOT NULL DEFAULT '', expiry_date VARCHAR(10) NOT NULL DEFAULT '', qty_milli BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, PRIMARY KEY (item_id, warehouse_id, location_id, batch, expiry_date) );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_movements ( id VARCHAR(191) PRIMARY KEY, item_id VARCHAR(191) NOT NULL, warehouse_id VARCHAR(191) NOT NULL, location_id VARCHAR(191) NOT NULL DEFAULT '', batch VARCHAR(64) NOT NULL DEFAULT '', expiry_date VARCHAR(10) NOT NULL DEFAULT '', kind VARCHAR(24) NOT NULL, qty_delta_milli BIGINT NOT NULL, qty_after_milli BIGINT NOT NULL, reason TEXT NOT NULL DEFAULT '', ref_type VARCHAR(24) NOT NULL DEFAULT '', ref_id VARCHAR(191) NOT NULL DEFAULT '', user_id VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_transfers ( id VARCHAR(191) PRIMARY KEY, from_warehouse_id VARCHAR(191) NOT NULL, from_location_id VARCHAR(191) NOT NULL DEFAULT '', to_warehouse_id VARCHAR(191) NOT NULL, to_location_id VARCHAR(191) NOT NULL DEFAULT '', status VARCHAR(16) NOT NULL DEFAULT 'draft', note TEXT NOT NULL DEFAULT '', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, sent_by VARCHAR(191) NOT NULL DEFAULT '', sent_at BIGINT, received_by VARCHAR(191) NOT NULL DEFAULT '', received_at BIGINT, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_transfer_lines ( id VARCHAR(191) PRIMARY KEY, transfer_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, batch VARCHAR(64) NOT NULL DEFAULT '', expiry_date VARCHAR(10) NOT NULL DEFAULT '', qty_milli BIGINT NOT NULL, received_qty_milli BIGINT );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_stocktakes ( id VARCHAR(191) PRIMARY KEY, warehouse_id VARCHAR(191) NOT NULL, location_id VARCHAR(191) NOT NULL DEFAULT '', status VARCHAR(16) NOT NULL DEFAULT 'counting', note TEXT NOT NULL DEFAULT '', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL, approved_by VARCHAR(191) NOT NULL DEFAULT '', approved_at BIGINT, updated_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_stocktake_lines ( id VARCHAR(191) PRIMARY KEY, stocktake_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, location_id VARCHAR(191) NOT NULL DEFAULT '', batch VARCHAR(64) NOT NULL DEFAULT '', expiry_date VARCHAR(10) NOT NULL DEFAULT '', expected_milli BIGINT NOT NULL DEFAULT 0, counted_milli BIGINT );
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_warehouse_members ( user_id VARCHAR(191) PRIMARY KEY, role VARCHAR(16) NOT NULL DEFAULT 'keeper', created_by VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL );
--> statement-breakpoint
CREATE INDEX ep_warehouse_locations_wh_idx ON ep_warehouse_locations (warehouse_id, code);
--> statement-breakpoint
CREATE INDEX ep_warehouse_items_ean_idx ON ep_warehouse_items (ean);
--> statement-breakpoint
CREATE INDEX ep_warehouse_items_barcode_idx ON ep_warehouse_items (barcode);
--> statement-breakpoint
CREATE INDEX ep_warehouse_stock_wh_idx ON ep_warehouse_stock (warehouse_id, item_id);
--> statement-breakpoint
CREATE INDEX ep_warehouse_movements_item_idx ON ep_warehouse_movements (item_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_warehouse_movements_wh_idx ON ep_warehouse_movements (warehouse_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_warehouse_transfers_status_idx ON ep_warehouse_transfers (status, created_at);
--> statement-breakpoint
CREATE INDEX ep_warehouse_transfer_lines_idx ON ep_warehouse_transfer_lines (transfer_id);
--> statement-breakpoint
CREATE INDEX ep_warehouse_stocktakes_wh_idx ON ep_warehouse_stocktakes (warehouse_id, created_at);
--> statement-breakpoint
CREATE INDEX ep_warehouse_stocktake_lines_idx ON ep_warehouse_stocktake_lines (stocktake_id);
