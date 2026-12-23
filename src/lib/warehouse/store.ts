/*
 * OpenWarehouse persistence. Tables are created lazily with CREATE TABLE IF
 * NOT EXISTS like the other ep_* modules (mirrored by the numbered
 * migrations in all three dialects), so no migration has to land before an
 * admin can switch the module on.
 *
 * - ep_warehouse_warehouses / _locations: warehouses and their positions
 *   (zone / rack / shelf / bin, code is the identifier people type/scan).
 * - ep_warehouse_items: SKU master data (internal code, EAN-13, extra
 *   barcode, unit, minimum stock, price in cents).
 * - ep_warehouse_stock: materialised balance per
 *   item x warehouse x location x batch x expiry ('' = none, so the
 *   primary key works the same on SQLite, PostgreSQL and MySQL).
 * - ep_warehouse_movements: the immutable ledger. Rows are only ever
 *   inserted; a mistake is fixed with a correction movement, never an edit.
 * - ep_warehouse_transfers(+_lines): draft -> sent (stock leaves the
 *   source) -> received (stock lands at the destination, possibly short).
 * - ep_warehouse_stocktakes(+_lines): expected vs counted, approval posts
 *   the differences as stocktake movements.
 * - ep_warehouse_members: keeper/manager grants on top of the workspace
 *   role (admins always manage, everyone else reads by default).
 *
 * Quantities are integer milli-units, prices integer cents, timestamps
 * epoch milliseconds (BIGINT). Raw SQL with ? placeholders runs on SQLite,
 * PostgreSQL and MySQL through the D1-shaped DB binding.
 */

import { ensureOnce } from "@/lib/ensure-once";

export type WarehouseDb = CloudflareEnv["DB"];

export const WAREHOUSE_TABLE_NAMES = [
	"ep_warehouse_warehouses",
	"ep_warehouse_locations",
	"ep_warehouse_items",
	"ep_warehouse_stock",
	"ep_warehouse_movements",
	"ep_warehouse_transfers",
	"ep_warehouse_transfer_lines",
	"ep_warehouse_stocktakes",
	"ep_warehouse_stocktake_lines",
	"ep_warehouse_members",
	"ep_warehouse_crm_links",
] as const;

export const WAREHOUSE_DDL = [
	`CREATE TABLE IF NOT EXISTS ep_warehouse_warehouses (
		id VARCHAR(191) PRIMARY KEY,
		code VARCHAR(64) NOT NULL UNIQUE,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		address TEXT NOT NULL DEFAULT '',
		archived INTEGER NOT NULL DEFAULT 0,
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_locations (
		id VARCHAR(191) PRIMARY KEY,
		warehouse_id VARCHAR(191) NOT NULL,
		code VARCHAR(64) NOT NULL,
		name TEXT NOT NULL DEFAULT '',
		zone VARCHAR(64) NOT NULL DEFAULT '',
		rack VARCHAR(64) NOT NULL DEFAULT '',
		shelf VARCHAR(64) NOT NULL DEFAULT '',
		bin VARCHAR(64) NOT NULL DEFAULT '',
		archived INTEGER NOT NULL DEFAULT 0,
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL,
		UNIQUE (warehouse_id, code)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_items (
		id VARCHAR(191) PRIMARY KEY,
		sku VARCHAR(64) NOT NULL UNIQUE,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		ean VARCHAR(13) UNIQUE,
		barcode VARCHAR(64) NOT NULL DEFAULT '',
		unit VARCHAR(16) NOT NULL DEFAULT 'pcs',
		min_stock_milli BIGINT NOT NULL DEFAULT 0,
		price_cents BIGINT,
		currency VARCHAR(3) NOT NULL DEFAULT 'CZK',
		track_batch INTEGER NOT NULL DEFAULT 0,
		external_ref TEXT NOT NULL DEFAULT '',
		archived INTEGER NOT NULL DEFAULT 0,
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_stock (
		item_id VARCHAR(191) NOT NULL,
		warehouse_id VARCHAR(191) NOT NULL,
		location_id VARCHAR(191) NOT NULL DEFAULT '',
		batch VARCHAR(64) NOT NULL DEFAULT '',
		expiry_date VARCHAR(10) NOT NULL DEFAULT '',
		qty_milli BIGINT NOT NULL DEFAULT 0,
		updated_at BIGINT NOT NULL,
		PRIMARY KEY (item_id, warehouse_id, location_id, batch, expiry_date)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_movements (
		id VARCHAR(191) PRIMARY KEY,
		item_id VARCHAR(191) NOT NULL,
		warehouse_id VARCHAR(191) NOT NULL,
		location_id VARCHAR(191) NOT NULL DEFAULT '',
		batch VARCHAR(64) NOT NULL DEFAULT '',
		expiry_date VARCHAR(10) NOT NULL DEFAULT '',
		kind VARCHAR(24) NOT NULL,
		qty_delta_milli BIGINT NOT NULL,
		qty_after_milli BIGINT NOT NULL,
		reason TEXT NOT NULL DEFAULT '',
		ref_type VARCHAR(24) NOT NULL DEFAULT '',
		ref_id VARCHAR(191) NOT NULL DEFAULT '',
		user_id VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_transfers (
		id VARCHAR(191) PRIMARY KEY,
		from_warehouse_id VARCHAR(191) NOT NULL,
		from_location_id VARCHAR(191) NOT NULL DEFAULT '',
		to_warehouse_id VARCHAR(191) NOT NULL,
		to_location_id VARCHAR(191) NOT NULL DEFAULT '',
		status VARCHAR(16) NOT NULL DEFAULT 'draft',
		note TEXT NOT NULL DEFAULT '',
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		sent_by VARCHAR(191) NOT NULL DEFAULT '',
		sent_at BIGINT,
		received_by VARCHAR(191) NOT NULL DEFAULT '',
		received_at BIGINT,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_transfer_lines (
		id VARCHAR(191) PRIMARY KEY,
		transfer_id VARCHAR(191) NOT NULL,
		item_id VARCHAR(191) NOT NULL,
		batch VARCHAR(64) NOT NULL DEFAULT '',
		expiry_date VARCHAR(10) NOT NULL DEFAULT '',
		qty_milli BIGINT NOT NULL,
		received_qty_milli BIGINT
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_stocktakes (
		id VARCHAR(191) PRIMARY KEY,
		warehouse_id VARCHAR(191) NOT NULL,
		location_id VARCHAR(191) NOT NULL DEFAULT '',
		status VARCHAR(16) NOT NULL DEFAULT 'counting',
		note TEXT NOT NULL DEFAULT '',
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		approved_by VARCHAR(191) NOT NULL DEFAULT '',
		approved_at BIGINT,
		updated_at BIGINT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_stocktake_lines (
		id VARCHAR(191) PRIMARY KEY,
		stocktake_id VARCHAR(191) NOT NULL,
		item_id VARCHAR(191) NOT NULL,
		location_id VARCHAR(191) NOT NULL DEFAULT '',
		batch VARCHAR(64) NOT NULL DEFAULT '',
		expiry_date VARCHAR(10) NOT NULL DEFAULT '',
		expected_milli BIGINT NOT NULL DEFAULT 0,
		counted_milli BIGINT
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_crm_links (
		id VARCHAR(191) PRIMARY KEY,
		item_id VARCHAR(191) NOT NULL,
		crm_entity_type VARCHAR(16) NOT NULL,
		crm_entity_id VARCHAR(191) NOT NULL,
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL,
		UNIQUE (item_id, crm_entity_type, crm_entity_id)
	)`,
	`CREATE TABLE IF NOT EXISTS ep_warehouse_members (
		user_id VARCHAR(191) PRIMARY KEY,
		role VARCHAR(16) NOT NULL DEFAULT 'keeper',
		created_by VARCHAR(191) NOT NULL DEFAULT '',
		created_at BIGINT NOT NULL
	)`,
];

export const WAREHOUSE_INDEXES = [
	"CREATE INDEX ep_warehouse_locations_wh_idx ON ep_warehouse_locations (warehouse_id, code)",
	"CREATE INDEX ep_warehouse_items_ean_idx ON ep_warehouse_items (ean)",
	"CREATE INDEX ep_warehouse_items_barcode_idx ON ep_warehouse_items (barcode)",
	"CREATE INDEX ep_warehouse_stock_wh_idx ON ep_warehouse_stock (warehouse_id, item_id)",
	"CREATE INDEX ep_warehouse_movements_item_idx ON ep_warehouse_movements (item_id, created_at)",
	"CREATE INDEX ep_warehouse_movements_wh_idx ON ep_warehouse_movements (warehouse_id, created_at)",
	"CREATE INDEX ep_warehouse_transfers_status_idx ON ep_warehouse_transfers (status, created_at)",
	"CREATE INDEX ep_warehouse_transfer_lines_idx ON ep_warehouse_transfer_lines (transfer_id)",
	"CREATE INDEX ep_warehouse_stocktakes_wh_idx ON ep_warehouse_stocktakes (warehouse_id, created_at)",
	"CREATE INDEX ep_warehouse_stocktake_lines_idx ON ep_warehouse_stocktake_lines (stocktake_id)",
	"CREATE INDEX ep_warehouse_crm_links_item_idx ON ep_warehouse_crm_links (item_id)",
	"CREATE INDEX ep_warehouse_crm_links_crm_idx ON ep_warehouse_crm_links (crm_entity_type, crm_entity_id)",
];

export async function ensureWarehouseTables(db: WarehouseDb): Promise<void> {
	await ensureOnce(db, "ep_warehouse", async () => {
		for (const statement of WAREHOUSE_DDL) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of WAREHOUSE_INDEXES) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}

/**
 * Runs a multi-statement warehouse operation atomically. On pooled
 * PostgreSQL/MySQL (and external SQLite) the DB handle exposes
 * `withTransaction`, which pins ONE connection and hands back a tx-bound
 * view — every statement inside `work` must go through that view. Issuing
 * a raw BEGIN through the pooled handle (the old approach) opened the
 * transaction on whichever connection the pool picked, ran the real work
 * on others, and could leak an open transaction back into the pool.
 * Plain D1 has no interactive transaction, so work runs sequentially there;
 * callers claim state transitions with conditional UPDATEs first so a
 * concurrent duplicate still fails instead of double-posting.
 */
export async function withWarehouseTransaction<T>(
	db: WarehouseDb,
	work: (tx: WarehouseDb) => Promise<T>,
): Promise<T> {
	const candidate = db as WarehouseDb & {
		withTransaction?: (fn: (tx: WarehouseDb) => Promise<T>) => Promise<T>;
	};
	if (typeof candidate.withTransaction === "function") {
		return candidate.withTransaction((tx) => work(tx as WarehouseDb));
	}
	return work(db);
}
