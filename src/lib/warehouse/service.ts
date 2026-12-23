/*
 * OpenWarehouse service: every actor-facing operation with its permission
 * check. Routes (session UI, /api/v1 API keys) and the assistant tools all
 * go through here, so the access model cannot drift between surfaces.
 *
 * Access model: a workspace admin manages everything including role
 * grants; a "manager" member maintains warehouses/locations/items and
 * approves stocktakes; a "keeper" member records movements, transfers and
 * counts; every other signed-in user reads. Stock never goes below zero,
 * and every balance change posts an immutable movement row in the same
 * operation — there is no update/delete path for the ledger.
 */

import { newId } from "@/lib/ids";
import { emitAutomateModuleEvent } from "@/lib/automate/events";
import {
	canManageWarehouse,
	canWriteStock,
	cleanExpiry,
	cleanOptionalText,
	computeAlerts,
	formatPriceCents,
	formatQtyMilli,
	ITEM_CSV_HEADER,
	itemsFromCsv,
	locationLabel,
	parseQtyMilli,
	STOCK_CSV_HEADER,
	stockFromCsv,
	stocktakeCanTransition,
	toCsv,
	transferCanTransition,
	validateItemInput,
	validateLocationInput,
	validateMovementInput,
	validateWarehouseInput,
	WAREHOUSE_LIMITS,
	WAREHOUSE_ROLES,
	type ItemInput,
	type MovementKind,
	type StockAlert,
	type TransferStatus,
	type WarehouseAccess,
	type WarehouseRole,
} from "./core";
import { ensureWarehouseTables, withWarehouseTransaction, type WarehouseDb } from "./store";
import { getUserModuleAccessDetailed } from "@/lib/workspace/module-access";

export class WarehouseError extends Error {
	constructor(
		message: string,
		readonly status: number = 400,
	) {
		super(message);
	}
}

export type WarehouseActor = { id: string; email: string; name?: string | null; role?: string | null };

export type Warehouse = {
	id: string; code: string; name: string; description: string; address: string;
	archived: boolean; createdAt: number; updatedAt: number;
};
export type WarehouseLocation = {
	id: string; warehouseId: string; code: string; name: string;
	zone: string; rack: string; shelf: string; bin: string; label: string;
	archived: boolean; createdAt: number; updatedAt: number;
};
export type WarehouseItem = {
	id: string; sku: string; name: string; description: string; ean: string | null;
	barcode: string; unit: string; minStockMilli: number; priceCents: number | null;
	currency: string; trackBatch: boolean; externalRef: string; archived: boolean;
	totalMilli: number; createdAt: number; updatedAt: number;
};
export type StockRow = {
	itemId: string; sku: string; itemName: string; unit: string;
	warehouseId: string; warehouseCode: string; warehouseName: string;
	locationId: string; locationCode: string; locationLabel: string;
	batch: string; expiryDate: string; qtyMilli: number; updatedAt: number;
};
export type Movement = {
	id: string; itemId: string; sku: string; itemName: string; unit: string;
	warehouseId: string; warehouseCode: string; locationId: string; locationCode: string;
	batch: string; expiryDate: string; kind: MovementKind; qtyDeltaMilli: number;
	qtyAfterMilli: number; reason: string; refType: string; refId: string;
	userId: string; userName: string; createdAt: number;
};
export type TransferLine = {
	id: string; itemId: string; sku: string; itemName: string; unit: string;
	batch: string; expiryDate: string; qtyMilli: number; receivedQtyMilli: number | null;
};
export type Transfer = {
	id: string; fromWarehouseId: string; fromWarehouseCode: string; fromLocationId: string; fromLocationCode: string;
	toWarehouseId: string; toWarehouseCode: string; toLocationId: string; toLocationCode: string;
	status: TransferStatus; note: string; createdBy: string; createdAt: number;
	sentAt: number | null; receivedAt: number | null; lines: TransferLine[];
};
export type StocktakeLine = {
	id: string; itemId: string; sku: string; itemName: string; unit: string;
	locationId: string; locationCode: string; batch: string; expiryDate: string;
	expectedMilli: number; countedMilli: number | null;
};
export type Stocktake = {
	id: string; warehouseId: string; warehouseCode: string; locationId: string; locationCode: string;
	status: string; note: string; createdBy: string; createdAt: number;
	approvedAt: number | null; lines: StocktakeLine[];
};
export type WarehouseMember = { userId: string; email: string; name: string; role: WarehouseRole };

type Row = Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) => String(value ?? "");
const bool = (value: unknown) => Boolean(num(value));

async function all(db: WarehouseDb, sql: string, ...binds: unknown[]): Promise<Row[]> {
	const { results } = await db.prepare(sql).bind(...(binds as never[])).all<Row>();
	return results ?? [];
}
async function first(db: WarehouseDb, sql: string, ...binds: unknown[]): Promise<Row | null> {
	return db.prepare(sql).bind(...(binds as never[])).first<Row>();
}
async function run(db: WarehouseDb, sql: string, ...binds: unknown[]): Promise<number> {
	const result = await db.prepare(sql).bind(...(binds as never[])).run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0);
}

/* ------------------------------------------------------------------- access */

export async function warehouseAccess(db: WarehouseDb, actor: WarehouseActor): Promise<WarehouseAccess> {
	if (actor.role === "admin") return "admin";
	await ensureWarehouseTables(db);
	const central = await getUserModuleAccessDetailed(db, actor, "warehouse");
	if (central.explicit) {
		// An explicit matrix grant is authoritative: a legacy membership
		// must not resurrect access an admin lowered to read/none.
		if (central.level === "manager") return "manager";
		if (central.level === "write") return "keeper";
		return "reader";
	}
	const member = await first(db, "SELECT role FROM ep_warehouse_members WHERE user_id = ? LIMIT 1", actor.id);
	if (member?.role === "manager") return "manager";
	if (member?.role === "keeper") return "keeper";
	return "reader";
}

async function requireAccess(db: WarehouseDb, actor: WarehouseActor, minimum: "keeper" | "manager" | "admin"): Promise<WarehouseAccess> {
	await ensureWarehouseTables(db);
	const access = await warehouseAccess(db, actor);
	const ok = minimum === "admin" ? access === "admin" : minimum === "manager" ? canManageWarehouse(access) : canWriteStock(access);
	if (!ok) {
		throw new WarehouseError(
			minimum === "admin"
				? "Only a workspace administrator can do that"
				: minimum === "manager"
					? "You need the warehouse manager role to do that"
					: "You need the warehouse keeper role to record stock changes",
			403,
		);
	}
	return access;
}

/* ------------------------------------------------------------------ mappers */

const toWarehouse = (row: Row): Warehouse => ({
	id: str(row.id), code: str(row.code), name: str(row.name), description: str(row.description),
	address: str(row.address), archived: bool(row.archived),
	createdAt: num(row.created_at), updatedAt: num(row.updated_at),
});
const toLocation = (row: Row): WarehouseLocation => {
	const base = {
		id: str(row.id), warehouseId: str(row.warehouse_id), code: str(row.code), name: str(row.name),
		zone: str(row.zone), rack: str(row.rack), shelf: str(row.shelf), bin: str(row.bin),
		archived: bool(row.archived), createdAt: num(row.created_at), updatedAt: num(row.updated_at),
	};
	return { ...base, label: locationLabel(base) };
};
const toItem = (row: Row, totalMilli = 0): WarehouseItem => ({
	id: str(row.id), sku: str(row.sku), name: str(row.name), description: str(row.description),
	ean: row.ean ? str(row.ean) : null, barcode: str(row.barcode), unit: str(row.unit) || "pcs",
	minStockMilli: num(row.min_stock_milli),
	priceCents: row.price_cents === null || row.price_cents === undefined ? null : num(row.price_cents),
	currency: str(row.currency) || "CZK", trackBatch: bool(row.track_batch),
	externalRef: str(row.external_ref), archived: bool(row.archived), totalMilli,
	createdAt: num(row.created_at), updatedAt: num(row.updated_at),
});

async function itemTotals(db: WarehouseDb): Promise<Map<string, number>> {
	const rows = await all(db, "SELECT item_id, SUM(qty_milli) AS total FROM ep_warehouse_stock GROUP BY item_id");
	return new Map(rows.map((row) => [str(row.item_id), num(row.total)]));
}

async function warehouseRow(db: WarehouseDb, id: string): Promise<Row> {
	const row = await first(db, "SELECT * FROM ep_warehouse_warehouses WHERE id = ? LIMIT 1", id);
	if (!row) throw new WarehouseError("Warehouse not found", 404);
	return row;
}
async function itemRow(db: WarehouseDb, id: string): Promise<Row> {
	const row = await first(db, "SELECT * FROM ep_warehouse_items WHERE id = ? LIMIT 1", id);
	if (!row) throw new WarehouseError("Item not found", 404);
	return row;
}
async function locationRow(db: WarehouseDb, warehouseId: string, locationId: string): Promise<Row | null> {
	if (!locationId) return null;
	const row = await first(db, "SELECT * FROM ep_warehouse_locations WHERE id = ? LIMIT 1", locationId);
	if (!row || str(row.warehouse_id) !== warehouseId) {
		throw new WarehouseError("Location does not belong to this warehouse");
	}
	return row;
}

const likePattern = (search: string) => `%${search.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`;

/** Clamp a caller-supplied page window: limit in 1..cap, offset >= 0 (both finite integers). */
export function warehousePage(limit: unknown, fallback: number, cap: number, offset: unknown): { limit: number; offset: number } {
	const rawLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : fallback;
	const rawOffset = typeof offset === "number" && Number.isFinite(offset) ? Math.trunc(offset) : 0;
	return { limit: Math.min(Math.max(rawLimit, 1), cap), offset: Math.max(rawOffset, 0) };
}

/* --------------------------------------------------------------- warehouses */

export async function listWarehouses(db: WarehouseDb): Promise<Warehouse[]> {
	await ensureWarehouseTables(db);
	return (await all(db, "SELECT * FROM ep_warehouse_warehouses ORDER BY archived ASC, code ASC LIMIT ?", WAREHOUSE_LIMITS.warehouses)).map(toWarehouse);
}

export async function createWarehouse(db: WarehouseDb, actor: WarehouseActor, input: unknown): Promise<Warehouse> {
	await requireAccess(db, actor, "manager");
	const parsed = validateWarehouseInput(input);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	const clash = await first(db, "SELECT id FROM ep_warehouse_warehouses WHERE LOWER(code) = LOWER(?) LIMIT 1", parsed.value.code);
	if (clash) throw new WarehouseError(`Warehouse code "${parsed.value.code}" is already used`, 409);
	const count = await first(db, "SELECT COUNT(*) AS n FROM ep_warehouse_warehouses");
	if (num(count?.n) >= WAREHOUSE_LIMITS.warehouses) throw new WarehouseError("Too many warehouses");
	const now = Date.now();
	const id = newId("wh");
	await run(db,
		"INSERT INTO ep_warehouse_warehouses (id, code, name, description, address, archived, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
		id, parsed.value.code, parsed.value.name, parsed.value.description, parsed.value.address, actor.id, now, now);
	return toWarehouse(await warehouseRow(db, id));
}

export async function updateWarehouse(db: WarehouseDb, actor: WarehouseActor, id: string, input: unknown): Promise<Warehouse> {
	await requireAccess(db, actor, "manager");
	const existing = await warehouseRow(db, id);
	const merged = {
		code: str(existing.code), name: str(existing.name),
		description: str(existing.description), address: str(existing.address),
		...(typeof input === "object" && input !== null ? input : {}),
	};
	const parsed = validateWarehouseInput(merged);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	const clash = await first(db, "SELECT id FROM ep_warehouse_warehouses WHERE LOWER(code) = LOWER(?) AND id <> ? LIMIT 1", parsed.value.code, id);
	if (clash) throw new WarehouseError(`Warehouse code "${parsed.value.code}" is already used`, 409);
	const archived = (input as Row)?.archived === undefined ? bool(existing.archived) : Boolean((input as Row).archived);
	await run(db,
		"UPDATE ep_warehouse_warehouses SET code = ?, name = ?, description = ?, address = ?, archived = ?, updated_at = ? WHERE id = ?",
		parsed.value.code, parsed.value.name, parsed.value.description, parsed.value.address, archived ? 1 : 0, Date.now(), id);
	return toWarehouse(await warehouseRow(db, id));
}

/** Deletes an unused warehouse; one with history is archived so the ledger keeps its meaning. */
export async function deleteWarehouse(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<{ archived: boolean }> {
	await requireAccess(db, actor, "manager");
	await warehouseRow(db, id);
	const stock = await first(db, "SELECT COALESCE(SUM(qty_milli), 0) AS total FROM ep_warehouse_stock WHERE warehouse_id = ?", id);
	if (num(stock?.total) !== 0) throw new WarehouseError("This warehouse still holds stock — move or issue it first", 409);
	const history = await first(db,
		"SELECT (SELECT COUNT(*) FROM ep_warehouse_movements WHERE warehouse_id = ?) + (SELECT COUNT(*) FROM ep_warehouse_transfers WHERE from_warehouse_id = ? OR to_warehouse_id = ?) + (SELECT COUNT(*) FROM ep_warehouse_stocktakes WHERE warehouse_id = ?) AS n",
		id, id, id, id);
	if (num(history?.n) > 0) {
		await run(db, "UPDATE ep_warehouse_warehouses SET archived = 1, updated_at = ? WHERE id = ?", Date.now(), id);
		return { archived: true };
	}
	await run(db, "DELETE FROM ep_warehouse_stock WHERE warehouse_id = ?", id);
	await run(db, "DELETE FROM ep_warehouse_locations WHERE warehouse_id = ?", id);
	await run(db, "DELETE FROM ep_warehouse_warehouses WHERE id = ?", id);
	return { archived: false };
}

/* ---------------------------------------------------------------- locations */

export async function listLocations(db: WarehouseDb, warehouseId?: string): Promise<WarehouseLocation[]> {
	await ensureWarehouseTables(db);
	const rows = warehouseId
		? await all(db, "SELECT * FROM ep_warehouse_locations WHERE warehouse_id = ? ORDER BY archived ASC, code ASC LIMIT ?", warehouseId, WAREHOUSE_LIMITS.locationsPerWarehouse)
		: await all(db, "SELECT * FROM ep_warehouse_locations ORDER BY warehouse_id ASC, archived ASC, code ASC LIMIT ?", WAREHOUSE_LIMITS.locationsPerWarehouse * 4);
	return rows.map(toLocation);
}

export async function createLocation(db: WarehouseDb, actor: WarehouseActor, warehouseId: string, input: unknown): Promise<WarehouseLocation> {
	await requireAccess(db, actor, "manager");
	await warehouseRow(db, warehouseId);
	const parsed = validateLocationInput(input);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	const clash = await first(db, "SELECT id FROM ep_warehouse_locations WHERE warehouse_id = ? AND LOWER(code) = LOWER(?) LIMIT 1", warehouseId, parsed.value.code);
	if (clash) throw new WarehouseError(`Location code "${parsed.value.code}" is already used in this warehouse`, 409);
	const now = Date.now();
	const id = newId("loc");
	await run(db,
		"INSERT INTO ep_warehouse_locations (id, warehouse_id, code, name, zone, rack, shelf, bin, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
		id, warehouseId, parsed.value.code, parsed.value.name, parsed.value.zone, parsed.value.rack, parsed.value.shelf, parsed.value.bin, now, now);
	return toLocation((await first(db, "SELECT * FROM ep_warehouse_locations WHERE id = ?", id))!);
}

export async function updateLocation(db: WarehouseDb, actor: WarehouseActor, id: string, input: unknown): Promise<WarehouseLocation> {
	await requireAccess(db, actor, "manager");
	const existing = await first(db, "SELECT * FROM ep_warehouse_locations WHERE id = ? LIMIT 1", id);
	if (!existing) throw new WarehouseError("Location not found", 404);
	const merged = {
		code: str(existing.code), name: str(existing.name), zone: str(existing.zone),
		rack: str(existing.rack), shelf: str(existing.shelf), bin: str(existing.bin),
		...(typeof input === "object" && input !== null ? input : {}),
	};
	const parsed = validateLocationInput(merged);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	const clash = await first(db, "SELECT id FROM ep_warehouse_locations WHERE warehouse_id = ? AND LOWER(code) = LOWER(?) AND id <> ? LIMIT 1", str(existing.warehouse_id), parsed.value.code, id);
	if (clash) throw new WarehouseError(`Location code "${parsed.value.code}" is already used in this warehouse`, 409);
	const archived = (input as Row)?.archived === undefined ? bool(existing.archived) : Boolean((input as Row).archived);
	await run(db,
		"UPDATE ep_warehouse_locations SET code = ?, name = ?, zone = ?, rack = ?, shelf = ?, bin = ?, archived = ?, updated_at = ? WHERE id = ?",
		parsed.value.code, parsed.value.name, parsed.value.zone, parsed.value.rack, parsed.value.shelf, parsed.value.bin, archived ? 1 : 0, Date.now(), id);
	return toLocation((await first(db, "SELECT * FROM ep_warehouse_locations WHERE id = ?", id))!);
}

export async function deleteLocation(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<{ archived: boolean }> {
	await requireAccess(db, actor, "manager");
	const existing = await first(db, "SELECT * FROM ep_warehouse_locations WHERE id = ? LIMIT 1", id);
	if (!existing) throw new WarehouseError("Location not found", 404);
	const stock = await first(db, "SELECT COALESCE(SUM(qty_milli), 0) AS total FROM ep_warehouse_stock WHERE location_id = ?", id);
	if (num(stock?.total) !== 0) throw new WarehouseError("This location still holds stock — move or issue it first", 409);
	const history = await first(db, "SELECT COUNT(*) AS n FROM ep_warehouse_movements WHERE location_id = ?", id);
	if (num(history?.n) > 0) {
		await run(db, "UPDATE ep_warehouse_locations SET archived = 1, updated_at = ? WHERE id = ?", Date.now(), id);
		return { archived: true };
	}
	await run(db, "DELETE FROM ep_warehouse_stock WHERE location_id = ?", id);
	await run(db, "DELETE FROM ep_warehouse_locations WHERE id = ?", id);
	return { archived: false };
}

/* -------------------------------------------------------------------- items */

export async function listItems(
	db: WarehouseDb,
	options: { search?: string; includeArchived?: boolean; limit?: number; offset?: number } = {},
): Promise<WarehouseItem[]> {
	await ensureWarehouseTables(db);
	const { limit, offset } = warehousePage(options.limit, 200, WAREHOUSE_LIMITS.itemsPerQuery, options.offset);
	const search = options.search?.trim();
	const where: string[] = [];
	const binds: unknown[] = [];
	if (!options.includeArchived) where.push("archived = 0");
	if (search) {
		where.push("(LOWER(sku) LIKE ? OR LOWER(name) LIKE ? OR ean = ? OR LOWER(barcode) = LOWER(?))");
		binds.push(likePattern(search), likePattern(search), search.replace(/[\s-]/g, ""), search);
	}
	const rows = await all(db,
		`SELECT * FROM ep_warehouse_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY archived ASC, sku ASC LIMIT ? OFFSET ?`,
		...binds, limit, offset);
	const totals = await itemTotals(db);
	return rows.map((row) => toItem(row, totals.get(str(row.id)) ?? 0));
}

async function assertItemCodesFree(db: WarehouseDb, value: ItemInput, exceptId?: string): Promise<void> {
	const skuClash = await first(db, "SELECT id FROM ep_warehouse_items WHERE LOWER(sku) = LOWER(?) AND id <> ? LIMIT 1", value.sku, exceptId ?? "");
	if (skuClash) throw new WarehouseError(`SKU "${value.sku}" is already used`, 409);
	if (value.ean) {
		const eanClash = await first(db, "SELECT sku FROM ep_warehouse_items WHERE ean = ? AND id <> ? LIMIT 1", value.ean, exceptId ?? "");
		if (eanClash) throw new WarehouseError(`EAN ${value.ean} already belongs to ${str(eanClash.sku)}`, 409);
	}
	if (value.barcode) {
		const barcodeClash = await first(db, "SELECT sku FROM ep_warehouse_items WHERE LOWER(barcode) = LOWER(?) AND id <> ? LIMIT 1", value.barcode, exceptId ?? "");
		if (barcodeClash) throw new WarehouseError(`Barcode "${value.barcode}" already belongs to ${str(barcodeClash.sku)}`, 409);
	}
}

async function insertItem(db: WarehouseDb, actor: WarehouseActor, value: ItemInput): Promise<string> {
	const now = Date.now();
	const id = newId("item");
	await run(db,
		`INSERT INTO ep_warehouse_items
		 (id, sku, name, description, ean, barcode, unit, min_stock_milli, price_cents, currency, track_batch, external_ref, archived, created_by, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
		id, value.sku, value.name, value.description, value.ean, value.barcode, value.unit,
		value.minStockMilli, value.priceCents, value.currency, value.trackBatch ? 1 : 0,
		value.externalRef, actor.id, now, now);
	return id;
}

export async function createItem(db: WarehouseDb, actor: WarehouseActor, input: unknown): Promise<WarehouseItem> {
	await requireAccess(db, actor, "manager");
	const parsed = validateItemInput(input);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	await assertItemCodesFree(db, parsed.value);
	const id = await insertItem(db, actor, parsed.value);
	return toItem(await itemRow(db, id), 0);
}

export async function updateItem(db: WarehouseDb, actor: WarehouseActor, id: string, input: unknown): Promise<WarehouseItem> {
	await requireAccess(db, actor, "manager");
	const existing = await itemRow(db, id);
	const merged = {
		sku: str(existing.sku), name: str(existing.name), description: str(existing.description),
		ean: existing.ean ? str(existing.ean) : "", barcode: str(existing.barcode), unit: str(existing.unit),
		minStock: formatQtyMilli(num(existing.min_stock_milli)),
		price: formatPriceCents(existing.price_cents === null ? null : num(existing.price_cents)),
		currency: str(existing.currency), trackBatch: bool(existing.track_batch),
		externalRef: str(existing.external_ref),
		...(typeof input === "object" && input !== null ? input : {}),
	};
	const parsed = validateItemInput(merged);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	if (parsed.value.unit !== str(existing.unit)) {
		const history = await first(db, "SELECT COUNT(*) AS n FROM ep_warehouse_movements WHERE item_id = ?", id);
		if (num(history?.n) > 0) throw new WarehouseError("The unit cannot change once movements exist — create a new item instead", 409);
	}
	await assertItemCodesFree(db, parsed.value, id);
	const archived = (input as Row)?.archived === undefined ? bool(existing.archived) : Boolean((input as Row).archived);
	await run(db,
		`UPDATE ep_warehouse_items SET sku = ?, name = ?, description = ?, ean = ?, barcode = ?, unit = ?,
		 min_stock_milli = ?, price_cents = ?, currency = ?, track_batch = ?, external_ref = ?, archived = ?, updated_at = ?
		 WHERE id = ?`,
		parsed.value.sku, parsed.value.name, parsed.value.description, parsed.value.ean, parsed.value.barcode,
		parsed.value.unit, parsed.value.minStockMilli, parsed.value.priceCents, parsed.value.currency,
		parsed.value.trackBatch ? 1 : 0, parsed.value.externalRef, archived ? 1 : 0, Date.now(), id);
	const totals = await itemTotals(db);
	return toItem(await itemRow(db, id), totals.get(id) ?? 0);
}

export async function deleteItem(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<{ archived: boolean }> {
	await requireAccess(db, actor, "manager");
	await itemRow(db, id);
	const stock = await first(db, "SELECT COALESCE(SUM(qty_milli), 0) AS total FROM ep_warehouse_stock WHERE item_id = ?", id);
	if (num(stock?.total) !== 0) throw new WarehouseError("This item still has stock — issue or correct it to zero first", 409);
	const history = await first(db, "SELECT COUNT(*) AS n FROM ep_warehouse_movements WHERE item_id = ?", id);
	if (num(history?.n) > 0) {
		await run(db, "UPDATE ep_warehouse_items SET archived = 1, updated_at = ? WHERE id = ?", Date.now(), id);
		return { archived: true };
	}
	await run(db, "DELETE FROM ep_warehouse_crm_links WHERE item_id = ?", id).catch(() => 0);
	await run(db, "DELETE FROM ep_warehouse_stock WHERE item_id = ?", id);
	await run(db, "DELETE FROM ep_warehouse_items WHERE id = ?", id);
	return { archived: false };
}

/** Scan/lookup: exact SKU, EAN or extra barcode (what a scanner types), with the item's stock. */
export async function lookupByCode(db: WarehouseDb, code: string): Promise<{ item: WarehouseItem; stock: StockRow[] } | null> {
	await ensureWarehouseTables(db);
	const cleaned = code.trim();
	if (!cleaned) return null;
	const digits = cleaned.replace(/[\s-]/g, "");
	const row = await first(db,
		"SELECT * FROM ep_warehouse_items WHERE LOWER(sku) = LOWER(?) OR ean = ? OR LOWER(barcode) = LOWER(?) LIMIT 1",
		cleaned, digits, cleaned);
	if (!row) return null;
	const totals = await itemTotals(db);
	const item = toItem(row, totals.get(str(row.id)) ?? 0);
	return { item, stock: await listStock(db, { itemId: item.id }) };
}

/* ------------------------------------------------------------ stock + ledger */

const STOCK_SELECT = `
	SELECT s.item_id, s.warehouse_id, s.location_id, s.batch, s.expiry_date, s.qty_milli, s.updated_at,
		i.sku, i.name AS item_name, i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
		COALESCE(l.code, '') AS location_code, COALESCE(l.zone, '') AS zone, COALESCE(l.rack, '') AS rack,
		COALESCE(l.shelf, '') AS shelf, COALESCE(l.bin, '') AS bin
	FROM ep_warehouse_stock s
	JOIN ep_warehouse_items i ON i.id = s.item_id
	JOIN ep_warehouse_warehouses w ON w.id = s.warehouse_id
	LEFT JOIN ep_warehouse_locations l ON l.id = s.location_id`;

const toStockRow = (row: Row): StockRow => ({
	itemId: str(row.item_id), sku: str(row.sku), itemName: str(row.item_name), unit: str(row.unit),
	warehouseId: str(row.warehouse_id), warehouseCode: str(row.warehouse_code), warehouseName: str(row.warehouse_name),
	locationId: str(row.location_id), locationCode: str(row.location_code),
	locationLabel: row.location_code
		? locationLabel({ code: str(row.location_code), zone: str(row.zone), rack: str(row.rack), shelf: str(row.shelf), bin: str(row.bin) })
		: "",
	batch: str(row.batch), expiryDate: str(row.expiry_date), qtyMilli: num(row.qty_milli), updatedAt: num(row.updated_at),
});

export async function listStock(
	db: WarehouseDb,
	options: { warehouseId?: string; itemId?: string; search?: string; includeZero?: boolean; limit?: number; offset?: number } = {},
): Promise<StockRow[]> {
	await ensureWarehouseTables(db);
	const where: string[] = [];
	const binds: unknown[] = [];
	if (!options.includeZero) where.push("s.qty_milli <> 0");
	if (options.warehouseId) { where.push("s.warehouse_id = ?"); binds.push(options.warehouseId); }
	if (options.itemId) { where.push("s.item_id = ?"); binds.push(options.itemId); }
	if (options.search?.trim()) {
		where.push("(LOWER(i.sku) LIKE ? OR LOWER(i.name) LIKE ? OR i.ean = ? OR LOWER(COALESCE(l.code, '')) LIKE ?)");
		const pattern = likePattern(options.search.trim());
		binds.push(pattern, pattern, options.search.trim().replace(/[\s-]/g, ""), pattern);
	}
	const { limit, offset } = warehousePage(options.limit, 500, WAREHOUSE_LIMITS.stockRowsPerQuery, options.offset);
	const rows = await all(db,
		`${STOCK_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY w.code ASC, i.sku ASC, s.batch ASC LIMIT ? OFFSET ?`,
		...binds, limit, offset);
	return rows.map(toStockRow);
}

type PostMovement = {
	item: Row; warehouseId: string; locationId: string; batch: string; expiryDate: string;
	kind: MovementKind; deltaMilli: number; reason: string; refType?: string; refId?: string;
};

/**
 * The one place balances change: conditional stock update (never below
 * zero, optimistic on the balance just read) plus the immutable ledger
 * row. If the ledger insert fails the balance update is reverted.
 */
async function postMovement(db: WarehouseDb, actor: WarehouseActor, post: PostMovement): Promise<{ id: string; qtyAfterMilli: number }> {
	const itemId = str(post.item.id);
	if (bool(post.item.track_batch) && !post.batch && post.deltaMilli > 0) {
		throw new WarehouseError(`Item ${str(post.item.sku)} tracks batches — a batch is required`);
	}
	const existing = await first(db,
		"SELECT qty_milli FROM ep_warehouse_stock WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ? LIMIT 1",
		itemId, post.warehouseId, post.locationId, post.batch, post.expiryDate);
	const before = existing ? num(existing.qty_milli) : 0;
	const after = before + post.deltaMilli;
	if (after < 0) {
		throw new WarehouseError(
			`Not enough stock of ${str(post.item.sku)} here: ${formatQtyMilli(before)} ${str(post.item.unit)} available, ${formatQtyMilli(-post.deltaMilli)} requested`,
			409,
		);
	}
	const now = Date.now();
	if (existing) {
		const changed = await run(db,
			`UPDATE ep_warehouse_stock SET qty_milli = ?, updated_at = ?
			 WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ? AND qty_milli = ?`,
			after, now, itemId, post.warehouseId, post.locationId, post.batch, post.expiryDate, before);
		if (!changed) throw new WarehouseError("Stock changed at the same time — check the balance and try again", 409);
	} else {
		await run(db,
			"INSERT INTO ep_warehouse_stock (item_id, warehouse_id, location_id, batch, expiry_date, qty_milli, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			itemId, post.warehouseId, post.locationId, post.batch, post.expiryDate, after, now);
	}
	const id = newId("mov");
	try {
		await run(db,
			`INSERT INTO ep_warehouse_movements
			 (id, item_id, warehouse_id, location_id, batch, expiry_date, kind, qty_delta_milli, qty_after_milli, reason, ref_type, ref_id, user_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, itemId, post.warehouseId, post.locationId, post.batch, post.expiryDate, post.kind,
			post.deltaMilli, after, post.reason, post.refType ?? "", post.refId ?? "", actor.id, now);
	} catch (error) {
		await run(db,
			"UPDATE ep_warehouse_stock SET qty_milli = ?, updated_at = ? WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ?",
			before, Date.now(), itemId, post.warehouseId, post.locationId, post.batch, post.expiryDate).catch(() => undefined);
		throw error;
	}
	// OpenAutomate hook: every posted movement (manual, transfer, stocktake)
	// may start flows. Best-effort outbox append; never fails the movement.
	await emitAutomateModuleEvent(db, {
		triggerType: "warehouse_event",
		event: "movement_posted",
		dedupeKey: `warehouse:movement_posted:${id}`,
		payload: {
			event: "movement_posted",
			movementId: id,
			itemId,
			sku: str(post.item.sku),
			itemName: str(post.item.name),
			warehouseId: post.warehouseId,
			warehouseCode: "",
			kind: post.kind,
			qty: formatQtyMilli(post.deltaMilli),
			qtyMilli: post.deltaMilli,
			qtyAfterMilli: after,
			batch: post.batch,
			expiryDate: post.expiryDate,
		},
		artifactKind: "warehouse_movement",
		artifactRefId: id,
	});
	return { id, qtyAfterMilli: after };
}

export async function recordMovement(
	db: WarehouseDb, actor: WarehouseActor, input: unknown,
): Promise<{ movementId: string; qtyAfterMilli: number; item: WarehouseItem; lowStock: boolean }> {
	await requireAccess(db, actor, "keeper");
	const itemId = typeof (input as Row)?.itemId === "string" ? str((input as Row).itemId) : "";
	if (!itemId) throw new WarehouseError("Item is required");
	const item = await itemRow(db, itemId);
	if (bool(item.archived)) throw new WarehouseError("This item is archived", 409);
	const parsed = validateMovementInput(input, str(item.unit));
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	const warehouse = await warehouseRow(db, parsed.value.warehouseId);
	if (bool(warehouse.archived)) throw new WarehouseError("This warehouse is archived", 409);
	await locationRow(db, parsed.value.warehouseId, parsed.value.locationId);
	const posted = await postMovement(db, actor, {
		item, warehouseId: parsed.value.warehouseId, locationId: parsed.value.locationId,
		batch: parsed.value.batch, expiryDate: parsed.value.expiryDate,
		kind: parsed.value.kind, deltaMilli: parsed.value.qtyMilli, reason: parsed.value.reason,
	});
	const totals = await itemTotals(db);
	const total = totals.get(itemId) ?? 0;
	const lowStock = num(item.min_stock_milli) > 0 && total <= num(item.min_stock_milli);
	if (lowStock) {
		// OpenAutomate hook: crossing to/below the minimum may start flows.
		// Deduped per movement; the sweep also re-checks daily.
		await emitAutomateModuleEvent(db, {
			triggerType: "warehouse_event",
			event: "low_stock",
			dedupeKey: `warehouse:low_stock:${itemId}:${posted.id}`,
			payload: {
				event: "low_stock",
				movementId: posted.id,
				itemId,
				sku: str(item.sku),
				itemName: str(item.name),
				warehouseId: parsed.value.warehouseId,
				warehouseCode: str(warehouse.code),
				qty: formatQtyMilli(total),
				qtyMilli: total,
				minStockMilli: num(item.min_stock_milli),
				batch: parsed.value.batch,
				expiryDate: parsed.value.expiryDate,
			},
			artifactKind: "warehouse_item",
			artifactRefId: itemId,
		});
	}
	return {
		movementId: posted.id, qtyAfterMilli: posted.qtyAfterMilli,
		item: toItem(item, total),
		lowStock,
	};
}

export async function listMovements(
	db: WarehouseDb,
	options: { itemId?: string; warehouseId?: string; kind?: string; search?: string; limit?: number; offset?: number } = {},
): Promise<Movement[]> {
	await ensureWarehouseTables(db);
	const where: string[] = [];
	const binds: unknown[] = [];
	if (options.itemId) { where.push("m.item_id = ?"); binds.push(options.itemId); }
	if (options.warehouseId) { where.push("m.warehouse_id = ?"); binds.push(options.warehouseId); }
	if (options.kind) { where.push("m.kind = ?"); binds.push(options.kind); }
	if (options.search?.trim()) {
		where.push("(LOWER(i.sku) LIKE ? OR LOWER(i.name) LIKE ? OR LOWER(m.reason) LIKE ? OR LOWER(m.batch) LIKE ?)");
		const pattern = likePattern(options.search.trim());
		binds.push(pattern, pattern, pattern, pattern);
	}
	const { limit, offset } = warehousePage(options.limit, 100, WAREHOUSE_LIMITS.movementsPerQuery, options.offset);
	const rows = await all(db,
		`SELECT m.*, i.sku, i.name AS item_name, i.unit, w.code AS warehouse_code,
			COALESCE(l.code, '') AS location_code, COALESCE(u.name, '') AS user_name
		 FROM ep_warehouse_movements m
		 JOIN ep_warehouse_items i ON i.id = m.item_id
		 JOIN ep_warehouse_warehouses w ON w.id = m.warehouse_id
		 LEFT JOIN ep_warehouse_locations l ON l.id = m.location_id
		 LEFT JOIN users u ON u.id = m.user_id
		 ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
		 ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`,
		...binds, limit, offset);
	return rows.map((row) => ({
		id: str(row.id), itemId: str(row.item_id), sku: str(row.sku), itemName: str(row.item_name), unit: str(row.unit),
		warehouseId: str(row.warehouse_id), warehouseCode: str(row.warehouse_code),
		locationId: str(row.location_id), locationCode: str(row.location_code),
		batch: str(row.batch), expiryDate: str(row.expiry_date), kind: str(row.kind) as MovementKind,
		qtyDeltaMilli: num(row.qty_delta_milli), qtyAfterMilli: num(row.qty_after_milli),
		reason: str(row.reason), refType: str(row.ref_type), refId: str(row.ref_id),
		userId: str(row.user_id), userName: str(row.user_name), createdAt: num(row.created_at),
	}));
}

/* ----------------------------------------------------------------- transfers */

const TRANSFER_SELECT = `
	SELECT t.*, fw.code AS from_code, tw.code AS to_code,
		COALESCE(fl.code, '') AS from_location_code, COALESCE(tl.code, '') AS to_location_code
	 FROM ep_warehouse_transfers t
	 JOIN ep_warehouse_warehouses fw ON fw.id = t.from_warehouse_id
	 JOIN ep_warehouse_warehouses tw ON tw.id = t.to_warehouse_id
	 LEFT JOIN ep_warehouse_locations fl ON fl.id = t.from_location_id
	 LEFT JOIN ep_warehouse_locations tl ON tl.id = t.to_location_id`;

function toTransfer(row: Row, lines: Row[]): Transfer {
	return {
		id: str(row.id),
		fromWarehouseId: str(row.from_warehouse_id), fromWarehouseCode: str(row.from_code),
		fromLocationId: str(row.from_location_id), fromLocationCode: str(row.from_location_code),
		toWarehouseId: str(row.to_warehouse_id), toWarehouseCode: str(row.to_code),
		toLocationId: str(row.to_location_id), toLocationCode: str(row.to_location_code),
		status: str(row.status) as TransferStatus, note: str(row.note),
		createdBy: str(row.created_by), createdAt: num(row.created_at),
		sentAt: row.sent_at === null ? null : num(row.sent_at),
		receivedAt: row.received_at === null ? null : num(row.received_at),
		lines: lines.map((line) => ({
			id: str(line.id), itemId: str(line.item_id), sku: str(line.sku), itemName: str(line.item_name),
			unit: str(line.unit), batch: str(line.batch), expiryDate: str(line.expiry_date),
			qtyMilli: num(line.qty_milli),
			receivedQtyMilli: line.received_qty_milli === null ? null : num(line.received_qty_milli),
		})),
	};
}

async function transferDetails(db: WarehouseDb, ids: string[]): Promise<Transfer[]> {
	if (ids.length === 0) return [];
	const marks = ids.map(() => "?").join(", ");
	const rows = await all(db, `${TRANSFER_SELECT} WHERE t.id IN (${marks})`, ...ids);
	const lineRows = await all(db,
		`SELECT tl.*, i.sku, i.name AS item_name, i.unit FROM ep_warehouse_transfer_lines tl
		 JOIN ep_warehouse_items i ON i.id = tl.item_id WHERE tl.transfer_id IN (${marks}) ORDER BY i.sku ASC`, ...ids);
	const linesByTransfer = new Map<string, Row[]>();
	for (const line of lineRows) {
		const list = linesByTransfer.get(str(line.transfer_id)) ?? [];
		list.push(line);
		linesByTransfer.set(str(line.transfer_id), list);
	}
	const byId = new Map(rows.map((row) => [str(row.id), toTransfer(row, linesByTransfer.get(str(row.id)) ?? [])]));
	return ids.map((id) => byId.get(id)).filter((t): t is Transfer => Boolean(t));
}

async function transferDetail(db: WarehouseDb, id: string): Promise<Transfer> {
	const [transfer] = await transferDetails(db, [id]);
	if (!transfer) throw new WarehouseError("Transfer not found", 404);
	return transfer;
}

export async function listTransfers(
	db: WarehouseDb,
	options: { status?: string; limit?: number; offset?: number } = {},
): Promise<Transfer[]> {
	await ensureWarehouseTables(db);
	const { limit, offset } = warehousePage(options.limit, 50, WAREHOUSE_LIMITS.transfersPerQuery, options.offset);
	const rows = options.status
		? await all(db, "SELECT id FROM ep_warehouse_transfers WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", options.status, limit, offset)
		: await all(db, "SELECT id FROM ep_warehouse_transfers ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", limit, offset);
	return transferDetails(db, rows.map((row) => str(row.id)));
}

export async function getTransfer(db: WarehouseDb, id: string): Promise<Transfer> {
	await ensureWarehouseTables(db);
	return transferDetail(db, id);
}

export async function createTransfer(db: WarehouseDb, actor: WarehouseActor, input: unknown): Promise<Transfer> {
	await requireAccess(db, actor, "keeper");
	if (typeof input !== "object" || input === null) throw new WarehouseError("Transfer must be an object");
	const raw = input as Row;
	const fromWarehouseId = str(raw.fromWarehouseId);
	const toWarehouseId = str(raw.toWarehouseId);
	const fromLocationId = str(raw.fromLocationId);
	const toLocationId = str(raw.toLocationId);
	if (!fromWarehouseId || !toWarehouseId) throw new WarehouseError("Source and destination warehouses are required");
	if (fromWarehouseId === toWarehouseId && fromLocationId === toLocationId) {
		throw new WarehouseError("Source and destination are the same place");
	}
	await warehouseRow(db, fromWarehouseId);
	await warehouseRow(db, toWarehouseId);
	await locationRow(db, fromWarehouseId, fromLocationId);
	await locationRow(db, toWarehouseId, toLocationId);
	const note = cleanOptionalText(raw.note, "Note", 500);
	if (!note.ok) throw new WarehouseError(note.error);
	const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
	if (rawLines.length === 0) throw new WarehouseError("A transfer needs at least one line");
	if (rawLines.length > WAREHOUSE_LIMITS.transferLines) throw new WarehouseError("Too many transfer lines");
	const lines: { item: Row; qtyMilli: number; batch: string; expiryDate: string }[] = [];
	for (const rawLine of rawLines) {
		const line = (typeof rawLine === "object" && rawLine !== null ? rawLine : {}) as Row;
		const item = await itemRow(db, str(line.itemId));
		const qty = parseQtyMilli(line.qty, str(item.unit));
		if (!qty.ok) throw new WarehouseError(`${str(item.sku)}: ${qty.error}`);
		if (qty.value <= 0) throw new WarehouseError(`${str(item.sku)}: quantity must be positive`);
		const batch = cleanOptionalText(line.batch, "Batch", 64);
		if (!batch.ok) throw new WarehouseError(batch.error);
		const expiry = cleanExpiry(line.expiryDate);
		if (!expiry.ok) throw new WarehouseError(expiry.error);
		lines.push({ item, qtyMilli: qty.value, batch: batch.value, expiryDate: expiry.value });
	}
	const now = Date.now();
	const id = newId("tr");
	await withWarehouseTransaction(db, async (tx) => {
		await run(tx,
			`INSERT INTO ep_warehouse_transfers
			 (id, from_warehouse_id, from_location_id, to_warehouse_id, to_location_id, status, note, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
			id, fromWarehouseId, fromLocationId, toWarehouseId, toLocationId, note.value, actor.id, now, now);
		for (const line of lines) {
			await run(tx,
				"INSERT INTO ep_warehouse_transfer_lines (id, transfer_id, item_id, batch, expiry_date, qty_milli) VALUES (?, ?, ?, ?, ?, ?)",
				newId("trl"), id, str(line.item.id), line.batch, line.expiryDate, line.qtyMilli);
		}
	});
	return transferDetail(db, id);
}

/** Draft -> sent: stock leaves the source (transfer_out movements). All lines are balance-checked first. */
export async function sendTransfer(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<Transfer> {
	await requireAccess(db, actor, "keeper");
	const transfer = await transferDetail(db, id);
	const transition = transferCanTransition(transfer.status, "send");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	for (const line of transfer.lines) {
		const stock = await first(db,
			"SELECT qty_milli FROM ep_warehouse_stock WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ? LIMIT 1",
			line.itemId, transfer.fromWarehouseId, transfer.fromLocationId, line.batch, line.expiryDate);
		const available = stock ? num(stock.qty_milli) : 0;
		if (available < line.qtyMilli) {
			throw new WarehouseError(
				`Not enough stock of ${line.sku} at the source: ${formatQtyMilli(available)} ${line.unit} available, ${formatQtyMilli(line.qtyMilli)} requested`,
				409,
			);
		}
	}
	await withWarehouseTransaction(db, async (tx) => {
		// Claim the transition first: a concurrent send loses here instead of
		// double-posting movements and only then discovering the status moved.
		const claimed = await run(tx, "UPDATE ep_warehouse_transfers SET status = 'sent', sent_by = ?, sent_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'",
			actor.id, Date.now(), Date.now(), id);
		if (!claimed) throw new WarehouseError("This transfer was already sent or cancelled", 409);
		for (const line of transfer.lines) {
			await postMovement(tx, actor, {
				item: await itemRow(tx, line.itemId),
				warehouseId: transfer.fromWarehouseId, locationId: transfer.fromLocationId,
				batch: line.batch, expiryDate: line.expiryDate, kind: "transfer_out",
				deltaMilli: -line.qtyMilli, reason: transfer.note, refType: "transfer", refId: id,
			});
		}
	});
	return transferDetail(db, id);
}

/** Sent -> received: stock lands at the destination; a line may arrive short (recorded, never invented). */
export async function receiveTransfer(
	db: WarehouseDb, actor: WarehouseActor, id: string,
	received: { lineId: string; qty: unknown }[] = [],
): Promise<Transfer> {
	await requireAccess(db, actor, "keeper");
	const transfer = await transferDetail(db, id);
	const transition = transferCanTransition(transfer.status, "receive");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	const receivedByLine = new Map(received.map((entry) => [entry.lineId, entry.qty]));
	const plan: { line: TransferLine; receivedMilli: number }[] = [];
	for (const line of transfer.lines) {
		let receivedMilli = line.qtyMilli;
		if (receivedByLine.has(line.id)) {
			const parsed = parseQtyMilli(receivedByLine.get(line.id), line.unit, "Received quantity");
			if (!parsed.ok) throw new WarehouseError(`${line.sku}: ${parsed.error}`);
			receivedMilli = parsed.value;
		}
		if (receivedMilli < 0 || receivedMilli > line.qtyMilli) {
			throw new WarehouseError(`${line.sku}: received quantity must be between 0 and ${formatQtyMilli(line.qtyMilli)}`);
		}
		plan.push({ line, receivedMilli });
	}
	await withWarehouseTransaction(db, async (tx) => {
		const claimed = await run(tx, "UPDATE ep_warehouse_transfers SET status = 'received', received_by = ?, received_at = ?, updated_at = ? WHERE id = ? AND status = 'sent'",
			actor.id, Date.now(), Date.now(), id);
		if (!claimed) throw new WarehouseError("This transfer was already received or cancelled", 409);
		for (const { line, receivedMilli } of plan) {
			await run(tx, "UPDATE ep_warehouse_transfer_lines SET received_qty_milli = ? WHERE id = ?", receivedMilli, line.id);
			if (receivedMilli > 0) {
				await postMovement(tx, actor, {
					item: await itemRow(tx, line.itemId),
					warehouseId: transfer.toWarehouseId, locationId: transfer.toLocationId,
					batch: line.batch, expiryDate: line.expiryDate, kind: "transfer_in",
					deltaMilli: receivedMilli,
					reason: receivedMilli < line.qtyMilli
						? `Received short: ${formatQtyMilli(receivedMilli)} of ${formatQtyMilli(line.qtyMilli)} ${line.unit}`
						: transfer.note,
					refType: "transfer", refId: id,
				});
			}
		}
	});
	return transferDetail(db, id);
}

/** Cancelling a sent transfer returns its stock to the source; a draft simply closes. */
export async function cancelTransfer(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<Transfer> {
	await requireAccess(db, actor, "keeper");
	const transfer = await transferDetail(db, id);
	const transition = transferCanTransition(transfer.status, "cancel");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	await withWarehouseTransaction(db, async (tx) => {
		const claimed = await run(tx,
			"UPDATE ep_warehouse_transfers SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = ?",
			Date.now(), id, transfer.status);
		if (!claimed) throw new WarehouseError("This transfer changed at the same time — reload and try again", 409);
		if (transfer.status === "sent") {
			for (const line of transfer.lines) {
				await postMovement(tx, actor, {
					item: await itemRow(tx, line.itemId),
					warehouseId: transfer.fromWarehouseId, locationId: transfer.fromLocationId,
					batch: line.batch, expiryDate: line.expiryDate, kind: "transfer_in",
					deltaMilli: line.qtyMilli, reason: "Transfer cancelled — stock returned",
					refType: "transfer", refId: id,
				});
			}
		}
	});
	return transferDetail(db, id);
}

/* ---------------------------------------------------------------- stocktakes */

const STOCKTAKE_SELECT = `
	SELECT st.*, w.code AS warehouse_code, COALESCE(l.code, '') AS location_code
	 FROM ep_warehouse_stocktakes st
	 JOIN ep_warehouse_warehouses w ON w.id = st.warehouse_id
	 LEFT JOIN ep_warehouse_locations l ON l.id = st.location_id`;

function toStocktake(row: Row, lines: Row[]): Stocktake {
	return {
		id: str(row.id), warehouseId: str(row.warehouse_id), warehouseCode: str(row.warehouse_code),
		locationId: str(row.location_id), locationCode: str(row.location_code),
		status: str(row.status), note: str(row.note), createdBy: str(row.created_by),
		createdAt: num(row.created_at),
		approvedAt: row.approved_at === null ? null : num(row.approved_at),
		lines: lines.map((line) => ({
			id: str(line.id), itemId: str(line.item_id), sku: str(line.sku), itemName: str(line.item_name),
			unit: str(line.unit), locationId: str(line.location_id), locationCode: str(line.location_code),
			batch: str(line.batch), expiryDate: str(line.expiry_date),
			expectedMilli: num(line.expected_milli),
			countedMilli: line.counted_milli === null ? null : num(line.counted_milli),
		})),
	};
}

async function stocktakeDetails(db: WarehouseDb, ids: string[]): Promise<Stocktake[]> {
	if (ids.length === 0) return [];
	const marks = ids.map(() => "?").join(", ");
	const rows = await all(db, `${STOCKTAKE_SELECT} WHERE st.id IN (${marks})`, ...ids);
	const lineRows = await all(db,
		`SELECT sl.*, i.sku, i.name AS item_name, i.unit, COALESCE(l.code, '') AS location_code
		 FROM ep_warehouse_stocktake_lines sl
		 JOIN ep_warehouse_items i ON i.id = sl.item_id
		 LEFT JOIN ep_warehouse_locations l ON l.id = sl.location_id
		 WHERE sl.stocktake_id IN (${marks}) ORDER BY i.sku ASC, sl.batch ASC`, ...ids);
	const linesByStocktake = new Map<string, Row[]>();
	for (const line of lineRows) {
		const list = linesByStocktake.get(str(line.stocktake_id)) ?? [];
		list.push(line);
		linesByStocktake.set(str(line.stocktake_id), list);
	}
	const byId = new Map(rows.map((row) => [str(row.id), toStocktake(row, linesByStocktake.get(str(row.id)) ?? [])]));
	return ids.map((id) => byId.get(id)).filter((t): t is Stocktake => Boolean(t));
}

async function stocktakeDetail(db: WarehouseDb, id: string): Promise<Stocktake> {
	const [stocktake] = await stocktakeDetails(db, [id]);
	if (!stocktake) throw new WarehouseError("Stocktake not found", 404);
	return stocktake;
}

export async function listStocktakes(
	db: WarehouseDb,
	options: { status?: string; limit?: number; offset?: number } = {},
): Promise<Stocktake[]> {
	await ensureWarehouseTables(db);
	const { limit, offset } = warehousePage(options.limit, 50, WAREHOUSE_LIMITS.stocktakesPerQuery, options.offset);
	const rows = options.status
		? await all(db, "SELECT id FROM ep_warehouse_stocktakes WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", options.status, limit, offset)
		: await all(db, "SELECT id FROM ep_warehouse_stocktakes ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?", limit, offset);
	return stocktakeDetails(db, rows.map((row) => str(row.id)));
}

export async function getStocktake(db: WarehouseDb, id: string): Promise<Stocktake> {
	await ensureWarehouseTables(db);
	return stocktakeDetail(db, id);
}

/** Snapshot the expected balances of a warehouse (or one location) for counting. */
export async function createStocktake(db: WarehouseDb, actor: WarehouseActor, input: unknown): Promise<Stocktake> {
	await requireAccess(db, actor, "keeper");
	const raw = (typeof input === "object" && input !== null ? input : {}) as Row;
	const warehouseId = str(raw.warehouseId);
	const locationId = str(raw.locationId);
	if (!warehouseId) throw new WarehouseError("Warehouse is required");
	await warehouseRow(db, warehouseId);
	await locationRow(db, warehouseId, locationId);
	const note = cleanOptionalText(raw.note, "Note", 500);
	if (!note.ok) throw new WarehouseError(note.error);
	const stock = locationId
		? await all(db, "SELECT * FROM ep_warehouse_stock WHERE warehouse_id = ? AND location_id = ? AND qty_milli <> 0 ORDER BY item_id ASC LIMIT ?", warehouseId, locationId, WAREHOUSE_LIMITS.stockRowsPerQuery)
		: await all(db, "SELECT * FROM ep_warehouse_stock WHERE warehouse_id = ? AND qty_milli <> 0 ORDER BY item_id ASC LIMIT ?", warehouseId, WAREHOUSE_LIMITS.stockRowsPerQuery);
	const now = Date.now();
	const id = newId("stk");
	await withWarehouseTransaction(db, async (tx) => {
		await run(tx,
			"INSERT INTO ep_warehouse_stocktakes (id, warehouse_id, location_id, status, note, created_by, created_at, updated_at) VALUES (?, ?, ?, 'counting', ?, ?, ?, ?)",
			id, warehouseId, locationId, note.value, actor.id, now, now);
		for (const row of stock) {
			await run(tx,
				"INSERT INTO ep_warehouse_stocktake_lines (id, stocktake_id, item_id, location_id, batch, expiry_date, expected_milli) VALUES (?, ?, ?, ?, ?, ?, ?)",
				newId("stkl"), id, str(row.item_id), str(row.location_id), str(row.batch), str(row.expiry_date), num(row.qty_milli));
		}
	});
	return stocktakeDetail(db, id);
}

/**
 * Record counted quantities. Lines may also be added for stock that was not
 * in the snapshot (expected 0) by naming the item — found on the shelf but
 * not in the system is exactly what a stocktake is for.
 */
export async function countStocktake(
	db: WarehouseDb, actor: WarehouseActor, id: string,
	counts: { lineId?: string; itemId?: string; locationId?: string; batch?: string; expiryDate?: string; qty: unknown }[],
): Promise<Stocktake> {
	await requireAccess(db, actor, "keeper");
	const stocktake = await stocktakeDetail(db, id);
	const transition = stocktakeCanTransition(stocktake.status as "counting", "count");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	if (counts.length > WAREHOUSE_LIMITS.stockRowsPerQuery) throw new WarehouseError("Too many count lines");
	// Validate the whole batch first, then write it in one transaction: a bad
	// line late in the list must not leave earlier lines half-counted.
	type Planned =
		| { kind: "update"; lineId: string; countedMilli: number }
		| { kind: "insert"; itemId: string; locationId: string; batch: string; expiryDate: string; expectedMilli: number; countedMilli: number };
	const plan: Planned[] = [];
	for (const count of counts) {
		if (count.lineId) {
			const line = stocktake.lines.find((candidate) => candidate.id === count.lineId);
			if (!line) throw new WarehouseError("Stocktake line not found", 404);
			const parsed = parseQtyMilli(count.qty, line.unit, "Counted quantity");
			if (!parsed.ok) throw new WarehouseError(`${line.sku}: ${parsed.error}`);
			if (parsed.value < 0) throw new WarehouseError(`${line.sku}: counted quantity must not be negative`);
			plan.push({ kind: "update", lineId: line.id, countedMilli: parsed.value });
		} else if (count.itemId) {
			const item = await itemRow(db, count.itemId);
			const locationId = count.locationId ?? stocktake.locationId;
			await locationRow(db, stocktake.warehouseId, locationId);
			const batch = cleanOptionalText(count.batch, "Batch", 64);
			if (!batch.ok) throw new WarehouseError(batch.error);
			const expiry = cleanExpiry(count.expiryDate);
			if (!expiry.ok) throw new WarehouseError(expiry.error);
			const parsed = parseQtyMilli(count.qty, str(item.unit), "Counted quantity");
			if (!parsed.ok) throw new WarehouseError(`${str(item.sku)}: ${parsed.error}`);
			if (parsed.value < 0) throw new WarehouseError(`${str(item.sku)}: counted quantity must not be negative`);
			const existing = stocktake.lines.find((line) =>
				line.itemId === count.itemId && line.locationId === locationId && line.batch === batch.value && line.expiryDate === expiry.value);
			if (existing) {
				plan.push({ kind: "update", lineId: existing.id, countedMilli: parsed.value });
			} else {
				const current = await first(db,
					"SELECT qty_milli FROM ep_warehouse_stock WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ? LIMIT 1",
					count.itemId, stocktake.warehouseId, locationId, batch.value, expiry.value);
				plan.push({
					kind: "insert", itemId: count.itemId, locationId, batch: batch.value, expiryDate: expiry.value,
					expectedMilli: current ? num(current.qty_milli) : 0, countedMilli: parsed.value,
				});
			}
		} else {
			throw new WarehouseError("Each count needs a lineId or an itemId");
		}
	}
	await withWarehouseTransaction(db, async (tx) => {
		// Re-check the status inside the transaction so counting cannot race approval.
		const still = await first(tx, "SELECT status FROM ep_warehouse_stocktakes WHERE id = ? LIMIT 1", id);
		if (str(still?.status) !== "counting") throw new WarehouseError("This stocktake is no longer being counted", 409);
		for (const step of plan) {
			if (step.kind === "update") {
				await run(tx, "UPDATE ep_warehouse_stocktake_lines SET counted_milli = ? WHERE id = ?", step.countedMilli, step.lineId);
			} else {
				await run(tx,
					"INSERT INTO ep_warehouse_stocktake_lines (id, stocktake_id, item_id, location_id, batch, expiry_date, expected_milli, counted_milli) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
					newId("stkl"), id, step.itemId, step.locationId, step.batch, step.expiryDate, step.expectedMilli, step.countedMilli);
			}
		}
		await run(tx, "UPDATE ep_warehouse_stocktakes SET updated_at = ? WHERE id = ?", Date.now(), id);
	});
	return stocktakeDetail(db, id);
}

/**
 * Approve: every line must be counted; each difference (counted minus the
 * snapshot) posts as a stocktake movement, so movements recorded while
 * counting are preserved rather than overwritten.
 */
export async function approveStocktake(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<Stocktake> {
	await requireAccess(db, actor, "manager");
	const stocktake = await stocktakeDetail(db, id);
	const transition = stocktakeCanTransition(stocktake.status as "counting", "approve");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	const uncounted = stocktake.lines.filter((line) => line.countedMilli === null);
	if (uncounted.length > 0) {
		throw new WarehouseError(`${uncounted.length} line(s) are not counted yet (${uncounted.slice(0, 5).map((line) => line.sku).join(", ")})`, 409);
	}
	await withWarehouseTransaction(db, async (tx) => {
		const claimed = await run(tx, "UPDATE ep_warehouse_stocktakes SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND status = 'counting'",
			actor.id, Date.now(), Date.now(), id);
		if (!claimed) throw new WarehouseError("This stocktake was already approved or cancelled", 409);
		for (const line of stocktake.lines) {
			const diff = (line.countedMilli ?? 0) - line.expectedMilli;
			if (diff === 0) continue;
			await postMovement(tx, actor, {
				item: await itemRow(tx, line.itemId),
				warehouseId: stocktake.warehouseId, locationId: line.locationId,
				batch: line.batch, expiryDate: line.expiryDate, kind: "stocktake",
				deltaMilli: diff,
				reason: `Stocktake: counted ${formatQtyMilli(line.countedMilli ?? 0)}, expected ${formatQtyMilli(line.expectedMilli)} ${line.unit}`,
				refType: "stocktake", refId: id,
			});
		}
	});
	return stocktakeDetail(db, id);
}

export async function cancelStocktake(db: WarehouseDb, actor: WarehouseActor, id: string): Promise<Stocktake> {
	await requireAccess(db, actor, "manager");
	const stocktake = await stocktakeDetail(db, id);
	const transition = stocktakeCanTransition(stocktake.status as "counting", "cancel");
	if (!transition.ok) throw new WarehouseError(transition.error, 409);
	const claimed = await run(db,
		"UPDATE ep_warehouse_stocktakes SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'counting'",
		Date.now(), id);
	if (!claimed) throw new WarehouseError("This stocktake changed at the same time — reload and try again", 409);
	return stocktakeDetail(db, id);
}

/* -------------------------------------------------------------------- alerts */

export async function listAlerts(
	db: WarehouseDb,
	options: { expiryWarnDays?: number; staleDays?: number; now?: number } = {},
): Promise<StockAlert[]> {
	await ensureWarehouseTables(db);
	const items = await all(db, "SELECT id, sku, name, unit, min_stock_milli, archived FROM ep_warehouse_items LIMIT ?", WAREHOUSE_LIMITS.items);
	const stock = await all(db, "SELECT item_id, warehouse_id, batch, expiry_date, qty_milli FROM ep_warehouse_stock WHERE qty_milli <> 0 LIMIT ?", WAREHOUSE_LIMITS.stockRowsPerQuery * 4);
	const lastMovements = await all(db, "SELECT item_id, MAX(created_at) AS last_at FROM ep_warehouse_movements GROUP BY item_id");
	return computeAlerts({
		items: items.map((row) => ({
			id: str(row.id), sku: str(row.sku), name: str(row.name), unit: str(row.unit),
			minStockMilli: num(row.min_stock_milli), archived: bool(row.archived),
		})),
		stock: stock.map((row) => ({
			itemId: str(row.item_id), warehouseId: str(row.warehouse_id), batch: str(row.batch),
			expiryDate: str(row.expiry_date), qtyMilli: num(row.qty_milli),
		})),
		lastMovementAt: new Map(lastMovements.map((row) => [str(row.item_id), num(row.last_at)])),
		now: options.now ?? Date.now(),
		expiryWarnDays: options.expiryWarnDays,
		staleDays: options.staleDays,
	});
}

/** Who gets pushed about stock: workspace admins plus warehouse members. */
export async function warehouseNotifyUserIds(db: WarehouseDb): Promise<string[]> {
	await ensureWarehouseTables(db);
	const admins = await all(db, "SELECT id FROM users WHERE role = 'admin' AND disabled IS NOT TRUE AND deleted_at IS NULL").catch(() => [] as Row[]);
	const members = await all(db, "SELECT user_id FROM ep_warehouse_members");
	return [...new Set([...admins.map((row) => str(row.id)), ...members.map((row) => str(row.user_id))])];
}

/* ------------------------------------------------------------------- members */

export async function listMembers(db: WarehouseDb, actor: WarehouseActor): Promise<WarehouseMember[]> {
	await requireAccess(db, actor, "manager");
	const rows = await all(db,
		`SELECT m.user_id, m.role, COALESCE(u.email, '') AS email, COALESCE(u.name, '') AS name
		 FROM ep_warehouse_members m LEFT JOIN users u ON u.id = m.user_id ORDER BY u.name ASC`);
	return rows.map((row) => ({
		userId: str(row.user_id), email: str(row.email), name: str(row.name),
		role: str(row.role) as WarehouseRole,
	}));
}

export async function setMember(db: WarehouseDb, actor: WarehouseActor, input: unknown): Promise<WarehouseMember> {
	await requireAccess(db, actor, "admin");
	const raw = (typeof input === "object" && input !== null ? input : {}) as Row;
	const email = str(raw.email).trim().toLowerCase();
	const role = str(raw.role);
	if (!email) throw new WarehouseError("Email is required");
	if (!(WAREHOUSE_ROLES as readonly string[]).includes(role)) {
		throw new WarehouseError(`Role must be one of: ${WAREHOUSE_ROLES.join(", ")}`);
	}
	const user = await first(db,
		"SELECT id, email, name, role FROM users WHERE LOWER(email) = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1", email);
	if (!user) throw new WarehouseError("No active workspace account with that email", 404);
	if (str(user.role) === "admin") throw new WarehouseError("Administrators already manage the warehouse");
	const existing = await first(db, "SELECT user_id FROM ep_warehouse_members WHERE user_id = ?", str(user.id));
	if (existing) {
		await run(db, "UPDATE ep_warehouse_members SET role = ? WHERE user_id = ?", role, str(user.id));
	} else {
		await run(db, "INSERT INTO ep_warehouse_members (user_id, role, created_by, created_at) VALUES (?, ?, ?, ?)",
			str(user.id), role, actor.id, Date.now());
	}
	return { userId: str(user.id), email: str(user.email), name: str(user.name), role: role as WarehouseRole };
}

export async function removeMember(db: WarehouseDb, actor: WarehouseActor, userId: string): Promise<void> {
	await requireAccess(db, actor, "admin");
	await run(db, "DELETE FROM ep_warehouse_members WHERE user_id = ?", userId);
}

/* ------------------------------------------------------------------ CSV in/out */

export async function exportItemsCsv(db: WarehouseDb): Promise<string> {
	await ensureWarehouseTables(db);
	const rows = await all(db, "SELECT * FROM ep_warehouse_items ORDER BY sku ASC LIMIT ?", WAREHOUSE_LIMITS.items);
	return toCsv(ITEM_CSV_HEADER, rows.map((row) => {
		const item = toItem(row);
		return [
			item.sku, item.name, item.description, item.ean ?? "", item.barcode, item.unit,
			formatQtyMilli(item.minStockMilli), formatPriceCents(item.priceCents), item.currency,
			item.trackBatch ? "1" : "0", item.externalRef,
		];
	}));
}

export async function exportStockCsv(db: WarehouseDb): Promise<string> {
	const stock = await listStock(db, { includeZero: false, limit: WAREHOUSE_LIMITS.stockRowsPerQuery });
	return toCsv(STOCK_CSV_HEADER, stock.map((row) => [
		row.sku, row.warehouseCode, row.locationCode, row.batch, row.expiryDate, formatQtyMilli(row.qtyMilli),
	]));
}

/** Item import upserts by SKU (existing items are updated, never duplicated). */
export async function importItemsCsv(
	db: WarehouseDb, actor: WarehouseActor, csv: string,
): Promise<{ created: number; updated: number; errors: { line: number; error: string }[] }> {
	await requireAccess(db, actor, "manager");
	const parsed = itemsFromCsv(csv);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	let created = 0;
	let updated = 0;
	const errors = [...parsed.value.errors];
	for (const value of parsed.value.rows) {
		try {
			const existing = await first(db, "SELECT id FROM ep_warehouse_items WHERE LOWER(sku) = LOWER(?) LIMIT 1", value.sku);
			if (existing) {
				await updateItem(db, actor, str(existing.id), {
					sku: value.sku, name: value.name, description: value.description, ean: value.ean ?? "",
					barcode: value.barcode, unit: value.unit, minStock: formatQtyMilli(value.minStockMilli),
					price: formatPriceCents(value.priceCents), currency: value.currency,
					trackBatch: value.trackBatch, externalRef: value.externalRef,
				});
				updated++;
			} else {
				await assertItemCodesFree(db, value);
				await insertItem(db, actor, value);
				created++;
			}
		} catch (error) {
			errors.push({ line: 0, error: `${value.sku}: ${error instanceof Error ? error.message : "import failed"}` });
		}
	}
	return { created, updated, errors };
}

/**
 * Opening-stock import: each row sets the absolute balance of its
 * item/warehouse/location/batch, posted as a correction movement with the
 * reason "CSV import" so the ledger explains where the number came from.
 */
export async function importStockCsv(
	db: WarehouseDb, actor: WarehouseActor, csv: string,
): Promise<{ applied: number; errors: { line: number; error: string }[] }> {
	await requireAccess(db, actor, "keeper");
	const parsed = stockFromCsv(csv);
	if (!parsed.ok) throw new WarehouseError(parsed.error);
	let applied = 0;
	const errors = [...parsed.value.errors];
	for (const row of parsed.value.rows) {
		try {
			const item = await first(db, "SELECT * FROM ep_warehouse_items WHERE LOWER(sku) = LOWER(?) LIMIT 1", row.sku);
			if (!item) throw new WarehouseError(`unknown SKU "${row.sku}"`);
			const warehouse = await first(db, "SELECT * FROM ep_warehouse_warehouses WHERE LOWER(code) = LOWER(?) LIMIT 1", row.warehouseCode);
			if (!warehouse) throw new WarehouseError(`unknown warehouse code "${row.warehouseCode}"`);
			let locationId = "";
			if (row.locationCode) {
				const location = await first(db,
					"SELECT id FROM ep_warehouse_locations WHERE warehouse_id = ? AND LOWER(code) = LOWER(?) LIMIT 1",
					str(warehouse.id), row.locationCode);
				if (!location) throw new WarehouseError(`unknown location code "${row.locationCode}" in ${row.warehouseCode}`);
				locationId = str(location.id);
			}
			const target = parseQtyMilli(row.qty, str(item.unit));
			if (!target.ok) throw new WarehouseError(target.error);
			if (target.value < 0) throw new WarehouseError("qty must not be negative");
			const current = await first(db,
				"SELECT qty_milli FROM ep_warehouse_stock WHERE item_id = ? AND warehouse_id = ? AND location_id = ? AND batch = ? AND expiry_date = ? LIMIT 1",
				str(item.id), str(warehouse.id), locationId, row.batch, row.expiryDate);
			const delta = target.value - (current ? num(current.qty_milli) : 0);
			if (delta !== 0) {
				await postMovement(db, actor, {
					item, warehouseId: str(warehouse.id), locationId, batch: row.batch,
					expiryDate: row.expiryDate, kind: "correction", deltaMilli: delta, reason: "CSV import",
				});
			}
			applied++;
		} catch (error) {
			errors.push({ line: 0, error: `${row.sku}: ${error instanceof Error ? error.message : "import failed"}` });
		}
	}
	return { applied, errors };
}

/* ------------------------------------------------------- CRM link seam */

/**
 * Optional CRM <-> Warehouse links. The link row lives with the warehouse
 * item and points at a CRM company/deal by id only — no CRM data is copied
 * and neither module needs the other enabled to keep working: with CRM off
 * the links simply render as ids, and creating one requires the CRM record
 * to actually exist (fail closed, no dangling pointers). `externalRef` stays
 * as the free-text reference for outside systems.
 */
export type WarehouseCrmLink = {
	id: string; itemId: string;
	crmEntityType: "company" | "deal"; crmEntityId: string;
	/** Display label resolved from CRM when its tables exist, else "". */
	label: string; createdAt: number;
};

const CRM_LINK_TABLE: Record<string, string> = { company: "ep_crm_companies", deal: "ep_crm_deals" };

export async function listItemCrmLinks(db: WarehouseDb, itemId: string): Promise<WarehouseCrmLink[]> {
	await ensureWarehouseTables(db);
	const rows = await all(db,
		"SELECT * FROM ep_warehouse_crm_links WHERE item_id = ? ORDER BY created_at ASC LIMIT 100", itemId)
		.catch(() => [] as Row[]);
	const links: WarehouseCrmLink[] = [];
	for (const row of rows) {
		const type = str(row.crm_entity_type) === "deal" ? "deal" : "company";
		const labelColumn = type === "deal" ? "title" : "name";
		const target = await first(db,
			`SELECT ${labelColumn} AS label FROM ${CRM_LINK_TABLE[type]} WHERE id = ? LIMIT 1`,
			str(row.crm_entity_id)).catch(() => null);
		links.push({
			id: str(row.id), itemId: str(row.item_id), crmEntityType: type,
			crmEntityId: str(row.crm_entity_id), label: str(target?.label), createdAt: num(row.created_at),
		});
	}
	return links;
}

export async function addItemCrmLink(
	db: WarehouseDb, actor: WarehouseActor, itemId: string, input: unknown,
): Promise<WarehouseCrmLink[]> {
	await requireAccess(db, actor, "manager");
	await itemRow(db, itemId);
	const raw = (typeof input === "object" && input !== null ? input : {}) as Row;
	const type = str(raw.crmEntityType);
	const entityId = str(raw.crmEntityId).trim();
	if (type !== "company" && type !== "deal") throw new WarehouseError('crmEntityType must be "company" or "deal"');
	if (!entityId || entityId.length > 191) throw new WarehouseError("crmEntityId is required");
	const target = await first(db, `SELECT id FROM ${CRM_LINK_TABLE[type]} WHERE id = ? LIMIT 1`, entityId)
		.catch(() => null);
	if (!target) throw new WarehouseError("CRM record not found (is OpenCRM enabled and the record still there?)", 404);
	const existing = await first(db,
		"SELECT id FROM ep_warehouse_crm_links WHERE item_id = ? AND crm_entity_type = ? AND crm_entity_id = ? LIMIT 1",
		itemId, type, entityId);
	if (!existing) {
		await run(db,
			"INSERT INTO ep_warehouse_crm_links (id, item_id, crm_entity_type, crm_entity_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			newId("wcl"), itemId, type, entityId, actor.id, Date.now());
	}
	return listItemCrmLinks(db, itemId);
}

export async function removeItemCrmLink(
	db: WarehouseDb, actor: WarehouseActor, itemId: string, linkId: string,
): Promise<WarehouseCrmLink[]> {
	await requireAccess(db, actor, "manager");
	await run(db, "DELETE FROM ep_warehouse_crm_links WHERE id = ? AND item_id = ?", linkId, itemId);
	return listItemCrmLinks(db, itemId);
}

/** Item detail for the UI and the assistant: the item, its stock rows, recent ledger. */
export async function getItemDetail(db: WarehouseDb, id: string): Promise<{ item: WarehouseItem; stock: StockRow[]; movements: Movement[]; crmLinks: WarehouseCrmLink[] }> {
	await ensureWarehouseTables(db);
	const row = await itemRow(db, id);
	const totals = await itemTotals(db);
	return {
		item: toItem(row, totals.get(id) ?? 0),
		stock: await listStock(db, { itemId: id, includeZero: true }),
		movements: await listMovements(db, { itemId: id, limit: 50 }),
		crmLinks: await listItemCrmLinks(db, id),
	};
}
