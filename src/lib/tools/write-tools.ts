/*
 * Write/action assistant tools for the modules that only had reads
 * (patch46 segment A): CRM records, warehouse items/transfers/stocktakes,
 * dashboards + widgets, tables bases/views/records, mind maps, automate
 * flows/approvals and personal UI preferences.
 *
 * Contract, same as the rest of the registry:
 *  - a tool exists only while its module is on;
 *  - every call re-checks the central access matrix (write) itself, so MCP
 *    and a stale chat cannot bypass a grant an admin just lowered;
 *  - in chat a write only PROPOSES (`pending_approval`); the user approves
 *    it in the universal approval card, unless an admin tool policy set
 *    confirm_mode=auto for this tool/user (registry then runs origin auto);
 *  - results carry `card` (inline card in chat) and, where a safe inverse
 *    exists, `undo: { action, input }` for the Undo button. Destructive
 *    deletes without a safe inverse deliberately have no undo.
 * The assistant still never sends mail and never issues accounting
 * documents; there is no such tool here.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
import { checkModuleAccess } from "@/lib/workspace/module-access";
import { getUserAppsMenuLayout, saveUserAppsMenuLayout } from "@/lib/workspace/apps-menu-prefs";
import { PREF_HIDE_TEMPLATES, setPreference } from "@/lib/workspace/preferences";
import type { ToolRunContext } from "./types";
import { CRM_ENTITIES } from "@/lib/crm/core";
import { createEntity, deleteEntity, getEntity, updateEntity, type CrmActor } from "@/lib/crm/service";
import {
	cancelStocktake,
	cancelTransfer,
	createItem,
	createStocktake,
	createTransfer,
	deleteItem,
	type WarehouseActor,
} from "@/lib/warehouse/service";
import { addWidget, createDashboard, deleteDashboard, deleteWidget, type DashboardsActor } from "@/lib/dashboards/service";
import {
	addView,
	createBase,
	createRecord,
	deleteBase,
	deleteRecord,
	deleteView,
	getRecord,
	updateRecord,
	type TablesActor,
} from "@/lib/tables/service";
import { blankMindDoc, createMindNode } from "@/lib/mind/model";
import { appendMindOps, createMindFile, loadMindMap } from "@/lib/mind/server";
import { newId } from "@/lib/ids";
import { validateDefinition } from "@/lib/automate/definition";
import { deleteFlow, getFlowRow, insertFlow, updateFlow } from "@/lib/automate/store";
import { decideFlowApproval, runFlowManually } from "@/lib/automate/service";

const WRITE = "mcp:workspace-write";
const id = z.string().min(1).max(191);
const fields = z.record(z.string().max(64), z.unknown());

type Card = { kind: string; title: string; subtitle?: string; url?: string };
const card = (kind: string, title: string, url?: string, subtitle?: string): Card => ({
	kind,
	title,
	...(url ? { url } : {}),
	...(subtitle ? { subtitle } : {}),
});
const undo = (action: string, input: Record<string, unknown>) => ({ action, input });

async function requireWrite(context: ToolRunContext, moduleId: WorkspaceModuleId) {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, moduleId))) {
		throw new Error(`The ${moduleId} module is disabled`);
	}
	const check = await checkModuleAccess(context.env.DB, context.user, moduleId, "write");
	if (!check.allowed) throw new Error(`You do not have write access to ${moduleId}`);
	return context.env.DB;
}

/** Chat writes are proposals; MCP/auto (approved or policy-auto) runs. */
function propose(context: ToolRunContext, action: string, input: unknown, changes: Record<string, unknown>) {
	if (context.origin !== "chat") return null;
	return { action, status: "pending_approval", input, changes };
}

const actor = (context: ToolRunContext) => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
	role: context.user.role,
});

/* ------------------------------------------------------------------- CRM */

const crmWriteTools: ToolEntry[] = [
	{
		name: "crm_create_record",
		description:
			"Create an OpenCRM record (company, contact, deal or ticket) from a fields object (e.g. name, email, stage, valueMinor, currency, companyId, status, priority). In chat this only proposes the record; the user approves it before anything is saved.",
		inputSchema: z.object({ entity: z.enum(CRM_ENTITIES), fields }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { entity: (typeof CRM_ENTITIES)[number]; fields: Record<string, unknown> }) => {
			const db = await requireWrite(context, "crm");
			const proposal = propose(context, "crm_create_record", input, { entity: input.entity, ...input.fields });
			if (proposal) return proposal;
			const item = (await createEntity(db, actor(context) as CrmActor, input.entity, input.fields)) as { id: string; name?: string; title?: string };
			return {
				item,
				card: card("crm", item.name ?? item.title ?? input.entity, "/crm", input.entity),
				undo: undo("crm_delete_record", { entity: input.entity, id: item.id }),
			};
		},
	},
	{
		name: "crm_update_record",
		description:
			"Update fields of one OpenCRM record (company, contact, deal or ticket) by id. In chat this only proposes the change; the user approves it first. Undo restores the previous values of the changed fields.",
		inputSchema: z.object({ entity: z.enum(CRM_ENTITIES), id, fields }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { entity: (typeof CRM_ENTITIES)[number]; id: string; fields: Record<string, unknown> }) => {
			const db = await requireWrite(context, "crm");
			const proposal = propose(context, "crm_update_record", input, { entity: input.entity, id: input.id, ...input.fields });
			if (proposal) return proposal;
			const before = (await getEntity(db, actor(context) as CrmActor, input.entity, input.id)) as unknown as Record<string, unknown>;
			const previous: Record<string, unknown> = {};
			for (const key of Object.keys(input.fields)) previous[key] = before[key] ?? null;
			const item = (await updateEntity(db, actor(context) as CrmActor, input.entity, input.id, input.fields)) as { id: string; name?: string; title?: string };
			return {
				item,
				card: card("crm", item.name ?? item.title ?? input.entity, "/crm", input.entity),
				undo: undo("crm_update_record", { entity: input.entity, id: input.id, fields: previous }),
			};
		},
	},
	{
		name: "crm_delete_record",
		description:
			"Delete one OpenCRM record (company, contact, deal or ticket) by id. Destructive and not undoable. In chat this only proposes the deletion; the user approves it first.",
		inputSchema: z.object({ entity: z.enum(CRM_ENTITIES), id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { entity: (typeof CRM_ENTITIES)[number]; id: string }) => {
			const db = await requireWrite(context, "crm");
			const proposal = propose(context, "crm_delete_record", input, { entity: input.entity, id: input.id });
			if (proposal) return proposal;
			await deleteEntity(db, actor(context) as CrmActor, input.entity, input.id);
			return { deleted: true, card: card("crm", `Deleted ${input.entity}`, "/crm") };
		},
	},
];

/* ------------------------------------------------------------- Warehouse */

const warehouseWriteTools: ToolEntry[] = [
	{
		name: "warehouse_create_item",
		description:
			"Create an OpenWarehouse item (sku and name required; optional ean, unit, minStock, price, currency, externalRef). In chat this only proposes the item; the user approves it first.",
		inputSchema: z.object({
			sku: z.string().trim().min(1).max(64),
			name: z.string().trim().min(1).max(200),
			ean: z.string().trim().max(32).optional(),
			unit: z.string().trim().max(16).optional(),
			minStock: z.union([z.number(), z.string()]).optional(),
			price: z.union([z.number(), z.string()]).optional(),
			currency: z.string().trim().max(8).optional(),
			externalRef: z.string().trim().max(191).optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_create_item", input, { sku: input.sku, name: input.name });
			if (proposal) return proposal;
			const item = await createItem(db, actor(context) as WarehouseActor, input);
			return {
				item,
				card: card("warehouse", item.name, "/warehouse/items", item.sku),
				undo: undo("warehouse_archive_item", { id: item.id }),
			};
		},
	},
	{
		name: "warehouse_archive_item",
		description: "Archive an OpenWarehouse item by id. In chat this only proposes it; the user approves it first.",
		inputSchema: z.object({ id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { id: string }) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_archive_item", input, { id: input.id });
			if (proposal) return proposal;
			const result = await deleteItem(db, actor(context) as WarehouseActor, input.id);
			return { ...result, card: card("warehouse", "Item archived", "/warehouse/items") };
		},
	},
	{
		name: "warehouse_create_transfer",
		description:
			"Create a draft OpenWarehouse transfer between warehouses (fromWarehouseId, toWarehouseId, lines of {itemId, qty}). It stays a draft: sending/receiving is a user action in OpenWarehouse. In chat this only proposes the transfer.",
		inputSchema: z.object({
			fromWarehouseId: id,
			toWarehouseId: id,
			fromLocationId: id.optional(),
			toLocationId: id.optional(),
			note: z.string().trim().max(500).optional(),
			lines: z.array(z.object({ itemId: id, qty: z.union([z.number(), z.string()]) })).min(1).max(100),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_create_transfer", input, {
				fromWarehouseId: input.fromWarehouseId,
				toWarehouseId: input.toWarehouseId,
				lines: Array.isArray(input.lines) ? input.lines.length : 0,
			});
			if (proposal) return proposal;
			const transfer = await createTransfer(db, actor(context) as WarehouseActor, input);
			return {
				transfer,
				card: card("warehouse", "Draft transfer", "/warehouse/transfers", transfer.status),
				undo: undo("warehouse_cancel_transfer", { id: transfer.id }),
			};
		},
	},
	{
		name: "warehouse_cancel_transfer",
		description: "Cancel a draft OpenWarehouse transfer by id. In chat this only proposes it.",
		inputSchema: z.object({ id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { id: string }) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_cancel_transfer", input, { id: input.id });
			if (proposal) return proposal;
			const transfer = await cancelTransfer(db, actor(context) as WarehouseActor, input.id);
			return { transfer, card: card("warehouse", "Transfer cancelled", "/warehouse/transfers") };
		},
	},
	{
		name: "warehouse_create_stocktake",
		description:
			"Start an OpenWarehouse stocktake (inventura) for a warehouse (optional locationId). Counting and approving stay user actions in OpenWarehouse. In chat this only proposes it.",
		inputSchema: z.object({ warehouseId: id, locationId: id.optional(), note: z.string().trim().max(500).optional() }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_create_stocktake", input, { warehouseId: input.warehouseId });
			if (proposal) return proposal;
			const stocktake = await createStocktake(db, actor(context) as WarehouseActor, input);
			return {
				stocktake,
				card: card("warehouse", "Stocktake started", "/warehouse/stocktakes", stocktake.status),
				undo: undo("warehouse_cancel_stocktake", { id: stocktake.id }),
			};
		},
	},
	{
		name: "warehouse_cancel_stocktake",
		description: "Cancel an OpenWarehouse stocktake by id. In chat this only proposes it.",
		inputSchema: z.object({ id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { id: string }) => {
			const db = await requireWrite(context, "warehouse");
			const proposal = propose(context, "warehouse_cancel_stocktake", input, { id: input.id });
			if (proposal) return proposal;
			const stocktake = await cancelStocktake(db, actor(context) as WarehouseActor, input.id);
			return { stocktake, card: card("warehouse", "Stocktake cancelled", "/warehouse/stocktakes") };
		},
	},
];

/* ------------------------------------------------------------ Dashboards */

const dashboardsWriteTools: ToolEntry[] = [
	{
		name: "dashboards_create",
		description:
			"Create an OpenDashboards dashboard (name, optional description, scope personal/team/instance — instance is admin-only). In chat this only proposes it.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(120),
			description: z.string().trim().max(500).optional(),
			scope: z.enum(["personal", "team", "instance"]).default("personal"),
			withSuggestedWidgets: z.boolean().optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireWrite(context, "dashboards");
			const proposal = propose(context, "dashboards_create", input, { name: input.name, scope: input.scope });
			if (proposal) return proposal;
			const dashboard = await createDashboard(db, actor(context) as DashboardsActor, input);
			return {
				dashboard,
				card: card("dashboards", dashboard.name, `/dashboards/${dashboard.id}`, dashboard.scope),
				undo: undo("dashboards_delete", { dashboardId: dashboard.id }),
			};
		},
	},
	{
		name: "dashboards_add_widget",
		description:
			"Add a widget to a dashboard (kind: tasks, calendar, drive, forms, ai_usage, tables, crm, warehouse, instance; optional title and config). Widgets only ever show data the viewer may read. In chat this only proposes it.",
		inputSchema: z.object({
			dashboardId: id,
			kind: z.enum(["tasks", "calendar", "drive", "forms", "ai_usage", "tables", "crm", "warehouse", "instance"]),
			title: z.string().trim().max(120).optional(),
			config: fields.optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { dashboardId: string; kind: string; title?: string; config?: Record<string, unknown> }) => {
			const db = await requireWrite(context, "dashboards");
			const proposal = propose(context, "dashboards_add_widget", input, { dashboardId: input.dashboardId, kind: input.kind, title: input.title });
			if (proposal) return proposal;
			const widget = await addWidget(db, actor(context) as DashboardsActor, input.dashboardId, input);
			return {
				widget,
				card: card("dashboards", widget.title || input.kind, `/dashboards/${input.dashboardId}`, input.kind),
				undo: undo("dashboards_delete_widget", { dashboardId: input.dashboardId, widgetId: widget.id }),
			};
		},
	},
	{
		name: "dashboards_delete",
		description: "Delete a dashboard by id. Destructive, not undoable. In chat this only proposes it.",
		inputSchema: z.object({ dashboardId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { dashboardId: string }) => {
			const db = await requireWrite(context, "dashboards");
			const proposal = propose(context, "dashboards_delete", input, { dashboardId: input.dashboardId });
			if (proposal) return proposal;
			await deleteDashboard(db, actor(context) as DashboardsActor, input.dashboardId);
			return { deleted: true, card: card("dashboards", "Dashboard deleted", "/dashboards") };
		},
	},
	{
		name: "dashboards_delete_widget",
		description: "Remove a widget from a dashboard. In chat this only proposes it.",
		inputSchema: z.object({ dashboardId: id, widgetId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { dashboardId: string; widgetId: string }) => {
			const db = await requireWrite(context, "dashboards");
			const proposal = propose(context, "dashboards_delete_widget", input, { ...input });
			if (proposal) return proposal;
			await deleteWidget(db, actor(context) as DashboardsActor, input.dashboardId, input.widgetId);
			return { deleted: true, card: card("dashboards", "Widget removed", `/dashboards/${input.dashboardId}`) };
		},
	},
];

/* ---------------------------------------------------------------- Tables */

const tablesWriteTools: ToolEntry[] = [
	{
		name: "tables_create_base",
		description: "Create an OpenTables base (name, optional description/first table name). In chat this only proposes it.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(120),
			description: z.string().trim().max(500).optional(),
			firstTableName: z.string().trim().max(120).optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_create_base", input, { name: input.name });
			if (proposal) return proposal;
			const base = await createBase(db, actor(context) as TablesActor, input);
			return {
				base,
				card: card("tables", base.name, `/tables/${base.id}`),
				undo: undo("tables_delete_base", { baseId: base.id }),
			};
		},
	},
	{
		name: "tables_delete_base",
		description: "Delete an OpenTables base by id. Destructive, not undoable. In chat this only proposes it.",
		inputSchema: z.object({ baseId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { baseId: string }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_delete_base", input, { baseId: input.baseId });
			if (proposal) return proposal;
			await deleteBase(db, actor(context) as TablesActor, input.baseId);
			return { deleted: true, card: card("tables", "Base deleted", "/tables") };
		},
	},
	{
		name: "tables_create_view",
		description:
			"Create a view on an OpenTables table (kind grid/kanban/calendar/gallery; kanban/calendar/gallery need the matching field id in config). In chat this only proposes it.",
		inputSchema: z.object({
			tableId: id,
			name: z.string().trim().min(1).max(120),
			kind: z.enum(["grid", "kanban", "calendar", "gallery"]).default("grid"),
			config: fields.optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { tableId: string; name: string; kind: string; config?: Record<string, unknown> }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_create_view", input, { tableId: input.tableId, name: input.name, kind: input.kind });
			if (proposal) return proposal;
			const view = await addView(db, actor(context) as TablesActor, input.tableId, input);
			return {
				view,
				card: card("tables", view.name, "/tables", view.kind),
				undo: undo("tables_delete_view", { tableId: input.tableId, viewId: view.id }),
			};
		},
	},
	{
		name: "tables_delete_view",
		description: "Delete an OpenTables view. In chat this only proposes it.",
		inputSchema: z.object({ tableId: id, viewId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { tableId: string; viewId: string }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_delete_view", input, { ...input });
			if (proposal) return proposal;
			await deleteView(db, actor(context) as TablesActor, input.tableId, input.viewId);
			return { deleted: true, card: card("tables", "View deleted", "/tables") };
		},
	},
	{
		name: "tables_create_record",
		description: "Add a record to an OpenTables table (values keyed by field id). In chat this only proposes it.",
		inputSchema: z.object({ tableId: id, values: fields }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { tableId: string; values: Record<string, unknown> }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_create_record", input, { tableId: input.tableId, values: input.values });
			if (proposal) return proposal;
			const record = await createRecord(db, actor(context) as TablesActor, input.tableId, input.values);
			return {
				record,
				card: card("tables", "Record added", "/tables"),
				undo: undo("tables_delete_record", { tableId: input.tableId, recordId: record.id }),
			};
		},
	},
	{
		name: "tables_update_record",
		description:
			"Update values of one OpenTables record (values keyed by field id). In chat this only proposes it; Undo restores the previous values.",
		inputSchema: z.object({ tableId: id, recordId: id, values: fields }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { tableId: string; recordId: string; values: Record<string, unknown> }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_update_record", input, { tableId: input.tableId, recordId: input.recordId, values: input.values });
			if (proposal) return proposal;
			const before = await getRecord(db, actor(context) as TablesActor, input.tableId, input.recordId);
			const previous: Record<string, unknown> = {};
			for (const key of Object.keys(input.values)) previous[key] = before.record.values[key] ?? null;
			const record = await updateRecord(db, actor(context) as TablesActor, input.tableId, input.recordId, input.values);
			return {
				record,
				card: card("tables", "Record updated", "/tables"),
				undo: undo("tables_update_record", { tableId: input.tableId, recordId: input.recordId, values: previous }),
			};
		},
	},
	{
		name: "tables_delete_record",
		description:
			"Delete one OpenTables record. In chat this only proposes it; Undo re-creates the record with its previous values (new id).",
		inputSchema: z.object({ tableId: id, recordId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { tableId: string; recordId: string }) => {
			const db = await requireWrite(context, "tables");
			const proposal = propose(context, "tables_delete_record", input, { ...input });
			if (proposal) return proposal;
			const before = await getRecord(db, actor(context) as TablesActor, input.tableId, input.recordId).catch(() => null);
			await deleteRecord(db, actor(context) as TablesActor, input.tableId, input.recordId);
			return {
				deleted: true,
				card: card("tables", "Record deleted", "/tables"),
				...(before ? { undo: undo("tables_create_record", { tableId: input.tableId, values: before.record.values }) } : {}),
			};
		},
	},
];

/* ------------------------------------------------------------------ Mind */

const mindWriteTools: ToolEntry[] = [
	{
		name: "mind_create_map",
		description:
			"Create an OpenMind mind map (title, optional root text and first-level branches). In chat this only proposes it.",
		inputSchema: z.object({
			title: z.string().trim().min(1).max(200),
			rootText: z.string().trim().max(500).optional(),
			branches: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { title: string; rootText?: string; branches?: string[] }) => {
			await requireWrite(context, "mind");
			const proposal = propose(context, "mind_create_map", input, { title: input.title, branches: input.branches ?? [] });
			if (proposal) return proposal;
			const doc = blankMindDoc(input.title, input.rootText);
			doc.root.children = (input.branches ?? []).map((text) => createMindNode(text));
			const created = await createMindFile(context.env, context.user as never, doc, null);
			if ("error" in created) throw new Error("Could not create the mind map");
			return { map: created, card: card("mind", created.name, `/mind/${created.id}`) };
		},
	},
	{
		name: "mind_add_node",
		description:
			"Add a node to an OpenMind map (mapId = Drive file id, text, optional parentId — defaults to the root). In chat this only proposes it; Undo removes the node.",
		inputSchema: z.object({ mapId: id, text: z.string().trim().min(1).max(500), parentId: id.optional() }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { mapId: string; text: string; parentId?: string }) => {
			await requireWrite(context, "mind");
			const proposal = propose(context, "mind_add_node", input, { mapId: input.mapId, text: input.text });
			if (proposal) return proposal;
			const state = await loadMindMap(context.env, context.user as never, input.mapId);
			if (!state || state.role === "viewer") throw new Error("Mind map not found or not editable");
			const node = createMindNode(input.text);
			const parentId = input.parentId ?? state.doc.root.id;
			const result = await appendMindOps(context.env, state.item, context.user as never, [
				{ opId: newId("mop"), op: { type: "add", parentId, node } },
			]);
			if (!result) throw new Error("Could not add the node");
			return {
				nodeId: node.id,
				card: card("mind", input.text, `/mind/${input.mapId}`),
				undo: undo("mind_remove_node", { mapId: input.mapId, nodeId: node.id }),
			};
		},
	},
	{
		name: "mind_remove_node",
		description: "Remove a node (and its subtree) from an OpenMind map. In chat this only proposes it.",
		inputSchema: z.object({ mapId: id, nodeId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { mapId: string; nodeId: string }) => {
			await requireWrite(context, "mind");
			const proposal = propose(context, "mind_remove_node", input, { ...input });
			if (proposal) return proposal;
			const state = await loadMindMap(context.env, context.user as never, input.mapId);
			if (!state || state.role === "viewer") throw new Error("Mind map not found or not editable");
			const result = await appendMindOps(context.env, state.item, context.user as never, [
				{ opId: newId("mop"), op: { type: "remove", nodeId: input.nodeId } },
			]);
			if (!result) throw new Error("Could not remove the node");
			return { removed: true, card: card("mind", "Node removed", `/mind/${input.mapId}`) };
		},
	},
];

/* -------------------------------------------------------------- Automate */

const automateWriteTools: ToolEntry[] = [
	{
		name: "automate_create_flow",
		description:
			"Create an OpenAutomate flow from a definition object ({trigger:{type,params}, steps:[{type,params}]}). Created disabled unless enabled=true. In chat this only proposes it; Undo deletes the flow.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(120),
			description: z.string().trim().max(500).optional(),
			enabled: z.boolean().default(false),
			definition: fields,
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { name: string; description?: string; enabled: boolean; definition: Record<string, unknown> }) => {
			const db = await requireWrite(context, "automate");
			const proposal = propose(context, "automate_create_flow", input, { name: input.name, enabled: input.enabled });
			if (proposal) return proposal;
			const validated = validateDefinition(input.definition);
			if (!validated.ok) {
				throw new Error(`Invalid flow definition: ${validated.errors.join("; ")}`);
			}
			const flowId = await insertFlow(db, {
				ownerId: context.user.id,
				name: input.name,
				description: input.description ?? "",
				enabled: input.enabled,
				definition: validated.definition,
			});
			return {
				flowId,
				card: card("automate", input.name, "/automate", input.enabled ? "enabled" : "disabled"),
				undo: undo("automate_delete_flow", { flowId }),
			};
		},
	},
	{
		name: "automate_delete_flow",
		description: "Delete an OpenAutomate flow you own. Destructive, not undoable. In chat this only proposes it.",
		inputSchema: z.object({ flowId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { flowId: string }) => {
			const db = await requireWrite(context, "automate");
			const proposal = propose(context, "automate_delete_flow", input, { flowId: input.flowId });
			if (proposal) return proposal;
			const flow = await getFlowRow(db, input.flowId);
			if (!flow || flow.owner_id !== context.user.id) throw new Error("Flow not found");
			await deleteFlow(db, input.flowId);
			return { deleted: true, card: card("automate", "Flow deleted", "/automate") };
		},
	},
	{
		name: "automate_toggle_flow",
		description: "Enable or disable an OpenAutomate flow you own. In chat this only proposes it; Undo flips it back.",
		inputSchema: z.object({ flowId: id, enabled: z.boolean() }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { flowId: string; enabled: boolean }) => {
			const db = await requireWrite(context, "automate");
			const proposal = propose(context, "automate_toggle_flow", input, { ...input });
			if (proposal) return proposal;
			const flow = await getFlowRow(db, input.flowId);
			if (!flow || flow.owner_id !== context.user.id) throw new Error("Flow not found");
			await updateFlow(db, input.flowId, { enabled: input.enabled });
			return {
				flowId: input.flowId,
				enabled: input.enabled,
				card: card("automate", flow.name, "/automate", input.enabled ? "enabled" : "disabled"),
				undo: undo("automate_toggle_flow", { flowId: input.flowId, enabled: !input.enabled }),
			};
		},
	},
	{
		name: "automate_run_flow",
		description:
			"Run an OpenAutomate flow you own now (manual trigger). Steps still run under your module permissions. In chat this only proposes the run.",
		inputSchema: z.object({ flowId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { flowId: string }) => {
			await requireWrite(context, "automate");
			const proposal = propose(context, "automate_run_flow", input, { flowId: input.flowId });
			if (proposal) return proposal;
			const result = await runFlowManually(context.env, input.flowId, context.user.id);
			return { result, card: card("automate", "Flow run started", "/automate") };
		},
	},
	{
		name: "automate_decide_approval",
		description:
			"Approve or reject a pending OpenAutomate approval that is waiting on you. In chat this only proposes the decision.",
		inputSchema: z.object({ approvalId: id, decision: z.enum(["approved", "rejected"]) }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { approvalId: string; decision: "approved" | "rejected" }) => {
			await requireWrite(context, "automate");
			const proposal = propose(context, "automate_decide_approval", input, { ...input });
			if (proposal) return proposal;
			const result = await decideFlowApproval(context.env, input.approvalId, context.user.id, input.decision);
			if (!result.ok) throw new Error(result.error || "Could not decide the approval");
			return { result, card: card("automate", `Approval ${input.decision}`, "/automate") };
		},
	},
];

/* ------------------------------------------------------ Personal UI prefs */

const personalTools: ToolEntry[] = [
	{
		name: "set_hide_templates",
		description: "Show or hide built-in template galleries for your account (Docs/Sheets/Slides/Forms/Mind/Dashboards). In chat this only proposes it.",
		inputSchema: z.object({ hidden: z.boolean() }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { hidden: boolean }) => {
			const proposal = propose(context, "set_hide_templates", input, { hidden: input.hidden });
			if (proposal) return proposal;
			await setPreference(context.env.DB, context.user.id, PREF_HIDE_TEMPLATES, input.hidden);
			return {
				hidden: input.hidden,
				card: card("preferences", input.hidden ? "Templates hidden" : "Templates shown"),
				undo: undo("set_hide_templates", { hidden: !input.hidden }),
			};
		},
	},
	{
		name: "update_apps_menu",
		description:
			"Pin or hide apps in your Apps Menu (app ids like app-crm, app-drive). Pinned/hidden replace the current lists when given. In chat this only proposes it.",
		inputSchema: z.object({
			pinned: z.array(z.string().max(64)).max(30).optional(),
			hidden: z.array(z.string().max(64)).max(100).optional(),
		}),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { pinned?: string[]; hidden?: string[] }) => {
			const proposal = propose(context, "update_apps_menu", input, { pinned: input.pinned, hidden: input.hidden });
			if (proposal) return proposal;
			const current = await getUserAppsMenuLayout(context.env.DB, context.user.id);
			const layout = await saveUserAppsMenuLayout(context.env.DB, context.user.id, {
				...current,
				...(input.pinned ? { pinned: input.pinned } : {}),
				...(input.hidden ? { hidden: input.hidden } : {}),
			});
			return {
				layout,
				card: card("preferences", "Apps Menu updated"),
				undo: undo("update_apps_menu", { pinned: current.pinned, hidden: current.hidden }),
			};
		},
	},
];

const MODULE_TOOLS: [WorkspaceModuleId, ToolEntry[]][] = [
	["crm", crmWriteTools],
	["warehouse", warehouseWriteTools],
	["dashboards", dashboardsWriteTools],
	["tables", tablesWriteTools],
	["mind", mindWriteTools],
	["automate", automateWriteTools],
];

/** Write tools of every enabled module, plus personal preference tools. */
export async function writeTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	const enabled = await Promise.all(MODULE_TOOLS.map(([moduleId]) => isWorkspaceModuleEnabled(env.DB, moduleId)));
	return [...MODULE_TOOLS.filter((_, i) => enabled[i]).flatMap(([, tools]) => tools), ...personalTools];
}
