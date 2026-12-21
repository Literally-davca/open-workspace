/*
 * OpenWarehouse assistant tools, offered through the shared tool registry
 * next to the other workspace modules. They only exist while the module is
 * on and every call re-checks it.
 *
 * The assistant reads stock and proposes movements/transfers — it never
 * changes stock itself. warehouse_propose_movement validates the proposal
 * against the real item/warehouse/balance and returns it for the user's
 * confirmation in the OpenWarehouse UI (or for a keeper to record), so a
 * hallucinated quantity can never reach the ledger.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { ToolRunContext } from "@/lib/tools/types";
import { formatQtyMilli, parseQtyMilli } from "./core";
import {
	getItemDetail,
	listAlerts,
	listItems,
	listStock,
	listWarehouses,
	lookupByCode,
	WarehouseError,
	type WarehouseActor,
	type WarehouseItem,
} from "./service";

const READ = "mcp:workspace-read";
const id = z.string().min(1).max(160);

const actorOf = (context: ToolRunContext): WarehouseActor => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
	role: context.user.role,
});

async function requireWarehouse(context: ToolRunContext) {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, "warehouse"))) {
		throw new Error("The warehouse module is disabled");
	}
	return context.env.DB;
}

const itemSummary = (item: WarehouseItem) => ({
	id: item.id,
	sku: item.sku,
	name: item.name,
	ean: item.ean,
	unit: item.unit,
	total: formatQtyMilli(item.totalMilli),
	minStock: formatQtyMilli(item.minStockMilli),
	archived: item.archived,
});

const warehouseToolEntries: ToolEntry[] = [
	{
		name: "warehouse_list_stock",
		description: "List OpenWarehouse stock levels, optionally filtered by a search text (SKU, name, EAN, location code) or a warehouse id. Quantities are decimal strings in the item's unit. Use warehouse_list_warehouses for warehouse ids.",
		inputSchema: z.object({
			search: z.string().trim().max(200).optional(),
			warehouseId: id.optional(),
			limit: z.number().int().min(1).max(200).default(100),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { search?: string; warehouseId?: string; limit?: number }) => {
			const db = await requireWarehouse(context);
			const stock = await listStock(db, { search: input.search, warehouseId: input.warehouseId, limit: input.limit ?? 100 });
			return {
				stock: stock.map((row) => ({
					sku: row.sku, name: row.itemName, warehouse: row.warehouseCode,
					location: row.locationCode || null, batch: row.batch || null,
					expiryDate: row.expiryDate || null,
					qty: formatQtyMilli(row.qtyMilli), unit: row.unit,
				})),
			};
		},
	},
	{
		name: "warehouse_list_warehouses",
		description: "List the OpenWarehouse warehouses with their codes and names.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireWarehouse(context);
			const warehouses = await listWarehouses(db);
			return { warehouses: warehouses.map((warehouse) => ({ id: warehouse.id, code: warehouse.code, name: warehouse.name, archived: warehouse.archived })) };
		},
	},
	{
		name: "warehouse_find_item",
		description: "Find an OpenWarehouse item by exact SKU, EAN-13 or barcode, or search items by text. Returns the item with its total stock and per-warehouse balances.",
		inputSchema: z.object({
			code: z.string().trim().min(1).max(200).describe("SKU, EAN, barcode, or a search text."),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { code: string }) => {
			const db = await requireWarehouse(context);
			const found = await lookupByCode(db, input.code);
			if (found) {
				return {
					item: itemSummary(found.item),
					stock: found.stock.map((row) => ({
						warehouse: row.warehouseCode, location: row.locationCode || null,
						batch: row.batch || null, expiryDate: row.expiryDate || null,
						qty: formatQtyMilli(row.qtyMilli), unit: row.unit,
					})),
				};
			}
			const items = await listItems(db, { search: input.code, includeArchived: true, limit: 20 });
			return { item: null, matches: items.map(itemSummary) };
		},
	},
	{
		name: "warehouse_alerts",
		description: "Current OpenWarehouse alerts: items at or below their minimum stock, batches expiring soon or already expired, and stocked items with no movement for a long time.",
		inputSchema: z.object({
			expiryWarnDays: z.number().int().min(0).max(365).default(30),
			staleDays: z.number().int().min(1).max(3650).default(90),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { expiryWarnDays?: number; staleDays?: number }) => {
			const db = await requireWarehouse(context);
			const alerts = await listAlerts(db, { expiryWarnDays: input.expiryWarnDays, staleDays: input.staleDays });
			return {
				alerts: alerts.map((alert) => {
					if (alert.kind === "low_stock") {
						return { kind: alert.kind, sku: alert.sku, name: alert.name, total: formatQtyMilli(alert.totalMilli), minStock: formatQtyMilli(alert.minStockMilli), unit: alert.unit };
					}
					if (alert.kind === "stale") {
						return { kind: alert.kind, sku: alert.sku, name: alert.name, total: formatQtyMilli(alert.totalMilli), daysSinceMovement: alert.daysSince };
					}
					return { kind: alert.kind, sku: alert.sku, name: alert.name, batch: alert.batch || null, expiryDate: alert.expiryDate, qty: formatQtyMilli(alert.qtyMilli), daysLeft: alert.daysLeft };
				}),
			};
		},
	},
	{
		name: "warehouse_propose_movement",
		description: "Validate and propose a stock movement (receipt, issue or correction) or a transfer between warehouses for the user's confirmation. This never changes stock: it returns the checked proposal, and the user records it in the OpenWarehouse UI. Give itemCode (SKU/EAN/barcode) or itemId, and warehouse codes or ids.",
		inputSchema: z.object({
			kind: z.enum(["receipt", "issue", "correction", "transfer"]),
			itemCode: z.string().trim().min(1).max(200).optional(),
			itemId: id.optional(),
			warehouseCode: z.string().trim().max(64).optional().describe("Warehouse for receipt/issue/correction, or the source warehouse for a transfer."),
			toWarehouseCode: z.string().trim().max(64).optional().describe("Destination warehouse, transfers only."),
			qty: z.string().trim().min(1).max(32).describe("Quantity as a decimal string, e.g. \"12\" or \"1.5\". Corrections may be negative."),
			reason: z.string().trim().max(500).optional(),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: {
			kind: "receipt" | "issue" | "correction" | "transfer";
			itemCode?: string; itemId?: string; warehouseCode?: string; toWarehouseCode?: string;
			qty: string; reason?: string;
		}) => {
			const db = await requireWarehouse(context);
			void actorOf(context);
			try {
				let item: WarehouseItem | null = null;
				if (input.itemId) item = (await getItemDetail(db, input.itemId)).item;
				else if (input.itemCode) item = (await lookupByCode(db, input.itemCode))?.item ?? null;
				if (!item) return { proposal: null, error: "Item not found — check the SKU/EAN or search with warehouse_find_item." };
				const warehouses = await listWarehouses(db);
				const byCode = (code?: string) => warehouses.find((warehouse) => warehouse.code.toLowerCase() === (code ?? "").toLowerCase());
				const warehouse = byCode(input.warehouseCode) ?? (warehouses.length === 1 ? warehouses[0] : undefined);
				if (!warehouse) return { proposal: null, error: "Warehouse not found — list them with warehouse_list_warehouses." };
				const parsed = parseQtyMilli(input.qty, item.unit);
				if (!parsed.ok) return { proposal: null, error: parsed.error };
				if (parsed.value === 0) return { proposal: null, error: "Quantity must not be zero." };
				if (input.kind !== "correction" && parsed.value < 0) return { proposal: null, error: "Quantity must be positive." };
				if (input.kind === "correction" && !input.reason) return { proposal: null, error: "A correction needs a reason." };
				let destination: { id: string; code: string; name: string } | null = null;
				if (input.kind === "transfer") {
					destination = byCode(input.toWarehouseCode) ?? null;
					if (!destination) return { proposal: null, error: "Destination warehouse not found." };
					if (destination.id === warehouse.id) return { proposal: null, error: "Source and destination are the same warehouse." };
				}
				const stock = await listStock(db, { itemId: item.id, warehouseId: warehouse.id, includeZero: true });
				const availableMilli = stock.reduce((sum, row) => sum + row.qtyMilli, 0);
				const leavesStock = input.kind === "issue" || input.kind === "transfer" || (input.kind === "correction" && parsed.value < 0);
				const neededMilli = Math.abs(parsed.value);
				return {
					proposal: {
						kind: input.kind,
						item: itemSummary(item),
						warehouse: { code: warehouse.code, name: warehouse.name },
						...(destination ? { toWarehouse: { code: destination.code, name: destination.name } } : {}),
						qty: formatQtyMilli(parsed.value),
						unit: item.unit,
						reason: input.reason ?? "",
						availableAtWarehouse: formatQtyMilli(availableMilli),
						feasible: !leavesStock || availableMilli >= neededMilli,
					},
					note: "Nothing was changed. Ask the user to confirm, then they record it in OpenWarehouse (Movements / Transfers). Never claim the stock was updated.",
				};
			} catch (error) {
				if (error instanceof WarehouseError) return { proposal: null, error: error.message };
				throw error;
			}
		},
	},
];

/** OpenWarehouse tools for the shared registry; empty while the module is off. */
export async function warehouseTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "warehouse"))) return [];
	return warehouseToolEntries;
}
