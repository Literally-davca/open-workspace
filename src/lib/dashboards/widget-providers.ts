/*
 * OpenDashboards widget provider registry.
 *
 * One provider per widget kind: it declares the workspace module it reads
 * (null for always-on sources) and computes the widget for ONE viewer.
 * Permission rules live inside the providers that need them (CRM,
 * warehouse and accounting re-check module-enabled + the viewer's read
 * access; forms/tables re-check pinned-source ownership), so adding a
 * source means adding one registry entry — the service never grows a new
 * switch arm, and a shared dashboard can never widen what a viewer reads.
 */

import { ensureOnce } from "@/lib/ensure-once";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { hasModuleAccess } from "@/lib/workspace/module-access";
import {
	DASHBOARDS_LIMITS,
	dayBuckets,
	dayKeyOf,
	emptyWidgetData,
	type DashboardScope,
	type DashboardWidget,
	type WidgetData,
	type WidgetKind,
} from "./core";
import type { DashboardRow, DashboardsDb } from "./store";

export type WidgetProviderActor = { id: string; email: string; name?: string | null; role: string };

export type WidgetProviderContext = {
	db: DashboardsDb;
	actor: WidgetProviderActor;
	dashboard: DashboardRow;
	widget: DashboardWidget;
	users: ScopeUsers;
	days: number;
	nowMs: number;
};

export type WidgetProvider = {
	kind: WidgetKind;
	/** Workspace module that must be enabled for this source, or null. */
	moduleId: string | null;
	compute: (ctx: WidgetProviderContext) => Promise<WidgetData>;
};

export type ScopeUsers = { ids: string[] | null }; // null = whole instance (admin checked by caller)

export async function scopeUsers(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	dashboard: DashboardRow,
	scope: DashboardScope,
): Promise<ScopeUsers> {
	if (scope === "instance") return { ids: null };
	if (scope === "personal") return { ids: [actor.id] };
	// team: owner + members, aggregate counts only
	const { results } = await db
		.prepare("SELECT user_id FROM ep_dashboard_members WHERE dashboard_id = ? LIMIT ?")
		.bind(dashboard.id, DASHBOARDS_LIMITS.membersPerDashboard)
		.all<{ user_id: string }>();
	return { ids: [...new Set([dashboard.owner_id, ...(results ?? []).map((row) => row.user_id)])] };
}

const placeholders = (ids: string[]) => ids.map(() => "?").join(", ");
const num = (value: unknown): number => {
	const parsed = Number(value ?? 0);
	return Number.isFinite(parsed) ? parsed : 0;
};

/** A source table may not exist yet (its module never ran): empty, not a 500. */
async function queryAll<T>(db: DashboardsDb, sql: string, binds: unknown[]): Promise<T[] | null> {
	try {
		const { results } = await db.prepare(sql).bind(...binds).all<T>();
		return results ?? [];
	} catch {
		return null;
	}
}
async function queryFirst<T>(db: DashboardsDb, sql: string, binds: unknown[]): Promise<T | null | undefined> {
	try {
		return (await db.prepare(sql).bind(...binds).first<T>()) ?? null;
	} catch {
		return undefined; // source missing
	}
}

async function tasksData(
	db: DashboardsDb,
	widget: DashboardWidget,
	users: ScopeUsers,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	const today = dayKeyOf(nowMs);
	const sinceMs = nowMs - days * 86_400_000;
	const where = users.ids ? `WHERE (user_id IN (${placeholders(users.ids)}) OR assignee_id IN (${placeholders(users.ids)}))` : "";
	const binds = users.ids ? [...users.ids, ...users.ids] : [];
	const row = await queryFirst<{ open: number; overdue: number; completed: number; due_soon: number; total: number }>(
		db,
		`SELECT
			SUM(CASE WHEN completed = 0 THEN 1 ELSE 0 END) AS open,
			SUM(CASE WHEN completed = 0 AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdue,
			SUM(CASE WHEN completed = 1 AND updated_at >= ? THEN 1 ELSE 0 END) AS completed,
			SUM(CASE WHEN completed = 0 AND due_date IS NOT NULL AND due_date >= ? AND due_date <= ? THEN 1 ELSE 0 END) AS due_soon,
			COUNT(*) AS total
		 FROM ep_tasks ${where}`,
		[today, sinceMs, today, dayKeyOf(nowMs + 7 * 86_400_000), ...binds],
	);
	if (row === undefined) return emptyWidgetData(widget, "source_missing");
	const byList = await queryAll<{ label: string; value: number }>(
		db,
		`SELECT list_name AS label, COUNT(*) AS value FROM ep_tasks ${where} ${where ? "AND" : "WHERE"} completed = 0 GROUP BY list_name ORDER BY value DESC LIMIT ?`,
		[...binds, DASHBOARDS_LIMITS.rowsMax],
	);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "open", value: num(row?.open) },
		{ key: "overdue", value: num(row?.overdue) },
		{ key: "completed_in_period", value: num(row?.completed) },
		{ key: "due_next_7_days", value: num(row?.due_soon) },
		{ key: "total", value: num(row?.total) },
	];
	data.series = [
		{ label: "open", value: num(row?.open) },
		{ label: "overdue", value: num(row?.overdue) },
		{ label: "completed", value: num(row?.completed) },
		{ label: "due_soon", value: num(row?.due_soon) },
	];
	data.rows = (byList ?? []).map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function calendarData(
	db: DashboardsDb,
	widget: DashboardWidget,
	users: ScopeUsers,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	// calendar_events.starts_at is epoch seconds in every dialect (schema kit).
	const fromSec = Math.floor(nowMs / 1000);
	const toSec = fromSec + days * 86_400;
	const where = users.ids ? `AND user_id IN (${placeholders(users.ids)})` : "";
	const rows = await queryAll<{ starts_at: number }>(
		db,
		`SELECT starts_at FROM calendar_events WHERE starts_at >= ? AND starts_at < ? AND (response_status IS NULL OR response_status NOT IN ('declined', 'cancelled')) ${where} ORDER BY starts_at ASC LIMIT 5000`,
		[fromSec, toSec, ...(users.ids ?? [])],
	);
	if (rows === null) return emptyWidgetData(widget, "source_missing");
	const buckets = new Map<string, number>();
	for (let i = 0; i < days; i += 1) buckets.set(dayKeyOf(nowMs + i * 86_400_000), 0);
	let todayCount = 0;
	for (const row of rows) {
		const key = dayKeyOf(num(row.starts_at) * 1000);
		if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + 1);
		if (key === dayKeyOf(nowMs)) todayCount += 1;
	}
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "upcoming", value: rows.length },
		{ key: "today", value: todayCount },
	];
	// A year of daily points is noise; cap the series, stats stay exact.
	data.series = [...buckets.entries()]
		.slice(0, DASHBOARDS_LIMITS.seriesMax)
		.map(([label, value]) => ({ label, value }));
	return data;
}

async function driveData(db: DashboardsDb, widget: DashboardWidget, users: ScopeUsers): Promise<WidgetData> {
	const where = users.ids ? `AND owner_id IN (${placeholders(users.ids)})` : "";
	const row = await queryFirst<{ files: number; folders: number; bytes: number; trashed: number }>(
		db,
		`SELECT
			SUM(CASE WHEN kind = 'file' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS files,
			SUM(CASE WHEN kind = 'folder' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS folders,
			SUM(CASE WHEN kind = 'file' AND trashed_at IS NULL THEN size ELSE 0 END) AS bytes,
			SUM(CASE WHEN trashed_at IS NOT NULL THEN 1 ELSE 0 END) AS trashed
		 FROM drive_items WHERE 1 = 1 ${where}`,
		users.ids ?? [],
	);
	if (row === undefined) return emptyWidgetData(widget, "source_missing");
	const sharedWhere = users.ids
		? `WHERE i.trashed_at IS NULL AND i.owner_id IN (${placeholders(users.ids)})`
		: "WHERE i.trashed_at IS NULL";
	const shared = await queryFirst<{ n: number }>(
		db,
		`SELECT COUNT(DISTINCT s.item_id) AS n FROM drive_shares s JOIN drive_items i ON i.id = s.item_id ${sharedWhere}`,
		users.ids ?? [],
	);
	const byType = await queryAll<{ label: string; value: number }>(
		db,
		`SELECT content_type AS label, SUM(size) AS value FROM drive_items
		 WHERE kind = 'file' AND trashed_at IS NULL ${where}
		 GROUP BY content_type ORDER BY value DESC LIMIT ?`,
		[...(users.ids ?? []), DASHBOARDS_LIMITS.rowsMax],
	);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "storage_bytes", value: num(row?.bytes), unit: "bytes" },
		{ key: "files", value: num(row?.files) },
		{ key: "folders", value: num(row?.folders) },
		{ key: "shared_items", value: num(shared?.n) },
		{ key: "trashed", value: num(row?.trashed) },
	];
	data.series = (byType ?? []).slice(0, 10).map((entry) => ({
		label: String(entry.label ?? ""),
		value: num(entry.value),
	}));
	data.rows = (byType ?? []).map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function formsData(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	widget: DashboardWidget,
	users: ScopeUsers,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	const sinceMs = nowMs - days * 86_400_000;
	await ensureOnce(db, "ep_forms_trashed_at", async () => {
		await db.prepare("ALTER TABLE ep_forms ADD COLUMN trashed_at BIGINT").run().catch(() => undefined);
	});
	const pinned = widget.config.sourceId;
	if (pinned) {
		// A pinned form is only read when the viewer owns it (or is admin);
		// team scope does not widen form access.
		const form = await queryFirst<{ owner_id: string; title: string; trashed_at: number | null }>(
			db,
			"SELECT owner_id, title, trashed_at FROM ep_forms WHERE id = ? LIMIT 1",
			[pinned],
		);
		if (form === undefined) return emptyWidgetData(widget, "source_missing");
		if (!form || form.trashed_at) return emptyWidgetData(widget, "source_missing");
		if (form.owner_id !== actor.id && actor.role !== "admin") return emptyWidgetData(widget, "source_forbidden");
	}
	const ownerWhere = users.ids ? `AND f.owner_id IN (${placeholders(users.ids)})` : "";
	const pinnedWhere = pinned ? "AND f.id = ?" : "";
	const binds = [...(users.ids ?? []), ...(pinned ? [pinned] : [])];
	const perForm = await queryAll<{ label: string; value: number; total: number }>(
		db,
		`SELECT f.title AS label,
			SUM(CASE WHEN r.submitted_at >= ? THEN 1 ELSE 0 END) AS value,
			COUNT(r.id) AS total
		 FROM ep_forms f LEFT JOIN ep_form_responses r ON r.form_id = f.id
		 WHERE f.trashed_at IS NULL ${ownerWhere} ${pinnedWhere}
		 GROUP BY f.id, f.title ORDER BY value DESC LIMIT ?`,
		[sinceMs, ...binds, DASHBOARDS_LIMITS.rowsMax],
	);
	if (perForm === null) return emptyWidgetData(widget, "source_missing");
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "responses_in_period", value: perForm.reduce((sum, entry) => sum + num(entry.value), 0) },
		{ key: "responses_total", value: perForm.reduce((sum, entry) => sum + num(entry.total), 0) },
		{ key: "forms", value: perForm.length },
	];
	data.series = perForm.slice(0, 10).map((entry) => ({ label: String(entry.label ?? ""), value: num(entry.value) }));
	data.rows = perForm.map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function aiUsageData(
	db: DashboardsDb,
	widget: DashboardWidget,
	users: ScopeUsers,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	// ep_ai_usage_detail carries user_id; the legacy ai_usage table does not,
	// so only detail rows can be scoped honestly.
	const sinceMs = nowMs - days * 86_400_000;
	const where = users.ids ? `AND user_id IN (${placeholders(users.ids)})` : "";
	const row = await queryFirst<{ calls: number; input_tokens: number; output_tokens: number; cost: number }>(
		db,
		`SELECT COUNT(*) AS calls,
			SUM(COALESCE(input_tokens, 0)) AS input_tokens,
			SUM(COALESCE(output_tokens, 0)) AS output_tokens,
			SUM(COALESCE(cost_usd_micros, 0)) AS cost
		 FROM ep_ai_usage_detail WHERE created_at >= ? ${where}`,
		[sinceMs, ...(users.ids ?? [])],
	);
	if (row === undefined) return emptyWidgetData(widget, "source_missing");
	const daily = await queryAll<{ created_at: number; cost: number }>(
		db,
		`SELECT created_at, COALESCE(cost_usd_micros, 0) AS cost FROM ep_ai_usage_detail
		 WHERE created_at >= ? ${where} ORDER BY created_at ASC LIMIT 10000`,
		[sinceMs, ...(users.ids ?? [])],
	);
	const byModel = await queryAll<{ label: string; value: number }>(
		db,
		`SELECT model AS label, SUM(COALESCE(cost_usd_micros, 0)) AS value FROM ep_ai_usage_detail
		 WHERE created_at >= ? ${where} GROUP BY model ORDER BY value DESC LIMIT ?`,
		[sinceMs, ...(users.ids ?? []), DASHBOARDS_LIMITS.rowsMax],
	);
	const buckets = new Map(dayBuckets(Math.min(days, DASHBOARDS_LIMITS.seriesMax), nowMs).map((day) => [day, 0]));
	for (const entry of daily ?? []) {
		const key = dayKeyOf(num(entry.created_at));
		if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + num(entry.cost));
	}
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "ai_calls", value: num(row?.calls) },
		{ key: "input_tokens", value: num(row?.input_tokens), unit: "tokens" },
		{ key: "output_tokens", value: num(row?.output_tokens), unit: "tokens" },
		{ key: "cost_usd_micros", value: num(row?.cost), unit: "usd_micros" },
	];
	data.series = [...buckets.entries()].map(([label, value]) => ({ label, value }));
	data.rows = (byModel ?? []).map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function tablesData(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	widget: DashboardWidget,
	users: ScopeUsers,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	const sinceMs = nowMs - days * 86_400_000;
	const pinned = widget.config.sourceId;
	// Accessible bases for this viewer: owned or member. Instance scope
	// (admin only) reads all; personal/team still only bases the viewer can
	// open, narrowed to bases owned by the scope's users.
	let baseFilter = "";
	const binds: unknown[] = [];
	if (users.ids) {
		baseFilter = `AND (b.owner_id IN (${placeholders(users.ids)}) OR b.id IN (SELECT base_id FROM ep_tables_members WHERE user_id = ?))`;
		binds.push(...users.ids, actor.id);
	}
	const pinnedWhere = pinned ? "AND t.id = ?" : "";
	if (pinned) binds.push(pinned);
	const perTable = await queryAll<{ label: string; value: number; recent: number }>(
		db,
		`SELECT t.name AS label, COUNT(r.id) AS value,
			SUM(CASE WHEN r.created_at >= ? THEN 1 ELSE 0 END) AS recent
		 FROM ep_tables_tables t
		 JOIN ep_tables_bases b ON b.id = t.base_id
		 LEFT JOIN ep_tables_records r ON r.table_id = t.id
		 WHERE 1 = 1 ${baseFilter} ${pinnedWhere}
		 GROUP BY t.id, t.name ORDER BY value DESC LIMIT ?`,
		[sinceMs, ...binds, DASHBOARDS_LIMITS.rowsMax],
	);
	if (perTable === null) return emptyWidgetData(widget, "source_missing");
	if (pinned && perTable.length === 0) return emptyWidgetData(widget, "source_forbidden");
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "records_total", value: perTable.reduce((sum, entry) => sum + num(entry.value), 0) },
		{ key: "records_in_period", value: perTable.reduce((sum, entry) => sum + num(entry.recent), 0) },
		{ key: "tables", value: perTable.length },
	];
	data.series = perTable.slice(0, 10).map((entry) => ({ label: String(entry.label ?? ""), value: num(entry.value) }));
	data.rows = perTable.map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function crmData(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	widget: DashboardWidget,
): Promise<WidgetData> {
	if (!(await isWorkspaceModuleEnabled(db, "crm"))) {
		return emptyWidgetData(widget, "source_missing");
	}
	if (!(await hasModuleAccess(db, actor, "crm", "read"))) {
		return emptyWidgetData(widget, "source_forbidden");
	}
	const companies = await queryFirst<{ total: number }>(db, "SELECT COUNT(*) AS total FROM ep_crm_companies", []);
	if (companies === undefined) return emptyWidgetData(widget, "source_missing");
	const dealsByStage = await queryAll<{ stage: string; count: number }>(
		db,
		"SELECT stage, COUNT(*) AS count FROM ep_crm_deals GROUP BY stage ORDER BY count DESC LIMIT ?",
		[DASHBOARDS_LIMITS.rowsMax],
	);
	const openTickets = await queryFirst<{ total: number }>(
		db,
		"SELECT COUNT(*) AS total FROM ep_crm_tickets WHERE status IN ('open', 'pending')",
		[],
	);
	const totalDeals = (dealsByStage ?? []).reduce((sum, entry) => sum + num(entry.count), 0);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "crm_companies", value: num(companies?.total) },
		{ key: "crm_deals", value: totalDeals },
		{ key: "crm_open_tickets", value: num(openTickets?.total) },
	];
	data.series = (dealsByStage ?? []).slice(0, 10).map((entry) => ({ label: String(entry.stage ?? ""), value: num(entry.count) }));
	data.rows = (dealsByStage ?? []).map((entry) => ({ label: String(entry.stage ?? ""), value: String(num(entry.count)) }));
	return data;
}

async function warehouseData(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	widget: DashboardWidget,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	if (!(await isWorkspaceModuleEnabled(db, "warehouse"))) {
		return emptyWidgetData(widget, "source_missing");
	}
	if (!(await hasModuleAccess(db, actor, "warehouse", "read"))) {
		return emptyWidgetData(widget, "source_forbidden");
	}
	const items = await queryFirst<{ total: number }>(
		db,
		"SELECT COUNT(*) AS total FROM ep_warehouse_items WHERE archived = 0",
		[],
	);
	if (items === undefined) return emptyWidgetData(widget, "source_missing");
	const sinceMs = nowMs - days * 86_400_000;
	const movements = await queryFirst<{ total: number }>(
		db,
		"SELECT COUNT(*) AS total FROM ep_warehouse_movements WHERE created_at >= ?",
		[sinceMs],
	);
	const byWarehouse = await queryAll<{ label: string; value: number }>(
		db,
		`SELECT w.code AS label, COUNT(DISTINCT s.item_id) AS value
		 FROM ep_warehouse_warehouses w
		 LEFT JOIN ep_warehouse_stock s ON s.warehouse_id = w.id AND s.qty_milli > 0
		 WHERE w.archived = 0
		 GROUP BY w.id, w.code ORDER BY value DESC LIMIT ?`,
		[DASHBOARDS_LIMITS.rowsMax],
	);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "warehouse_items", value: num(items?.total) },
		{ key: "warehouse_movements", value: num(movements?.total) },
		{ key: "warehouse_warehouses", value: (byWarehouse ?? []).length },
	];
	data.series = (byWarehouse ?? []).slice(0, 10).map((entry) => ({ label: String(entry.label ?? ""), value: num(entry.value) }));
	data.rows = (byWarehouse ?? []).map((entry) => ({ label: String(entry.label ?? ""), value: String(num(entry.value)) }));
	return data;
}

async function accountingData(
	db: DashboardsDb,
	actor: WidgetProviderActor,
	widget: DashboardWidget,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	if (!(await isWorkspaceModuleEnabled(db, "accounting"))) {
		return emptyWidgetData(widget, "source_missing");
	}
	// Accounting access is admins + users an admin selected (ep_accounting_access),
	// with the central matrix read grant honoured too. Sharing a dashboard
	// never widens this: the check is per viewer, like CRM/warehouse.
	if (actor.role !== "admin" && !(await hasModuleAccess(db, actor, "accounting", "read"))) {
		const granted = await queryFirst<{ user_id: string }>(
			db, "SELECT user_id FROM ep_accounting_access WHERE user_id = ? LIMIT 1", [actor.id]);
		if (!granted) return emptyWidgetData(widget, "source_forbidden");
	}
	const today = dayKeyOf(nowMs);
	const sinceDate = dayKeyOf(nowMs - days * 86_400_000);
	const invoices = await queryFirst<{ unpaid: number; overdue: number; issued: number }>(
		db,
		`SELECT
			SUM(CASE WHEN status = 'issued' AND paid_minor < total_minor THEN 1 ELSE 0 END) AS unpaid,
			SUM(CASE WHEN status = 'issued' AND paid_minor < total_minor AND due_date < ? THEN 1 ELSE 0 END) AS overdue,
			SUM(CASE WHEN direction = 'issued' AND issue_date >= ? THEN 1 ELSE 0 END) AS issued
		 FROM ep_accounting_invoices`,
		[today, sinceDate],
	);
	if (invoices === undefined) return emptyWidgetData(widget, "source_missing");
	const byStatus = await queryAll<{ label: string; value: number }>(
		db,
		"SELECT status AS label, COUNT(*) AS value FROM ep_accounting_invoices GROUP BY status ORDER BY value DESC LIMIT ?",
		[DASHBOARDS_LIMITS.rowsMax],
	);
	// Unpaid totals stay per currency — summing CZK and EUR minor units into
	// one number would be a lie, so they ride in rows, not in a stat.
	const unpaidByCurrency = await queryAll<{ currency: string; total_minor: number }>(
		db,
		`SELECT currency, SUM(total_minor - paid_minor) AS total_minor FROM ep_accounting_invoices
		 WHERE status = 'issued' AND paid_minor < total_minor
		 GROUP BY currency ORDER BY currency ASC LIMIT ?`,
		[DASHBOARDS_LIMITS.rowsMax],
	);
	const cashflow = await queryFirst<{ income: number; expense: number }>(
		db,
		`SELECT
			SUM(CASE WHEN kind = 'income' THEN amount_minor ELSE 0 END) AS income,
			SUM(CASE WHEN kind = 'expense' THEN amount_minor ELSE 0 END) AS expense
		 FROM ep_accounting_transactions WHERE date >= ?`,
		[sinceDate],
	);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "accounting_unpaid", value: num(invoices?.unpaid) },
		{ key: "accounting_overdue", value: num(invoices?.overdue) },
		{ key: "accounting_issued_in_period", value: num(invoices?.issued) },
		// Minor units; the UI shows the raw number, rows carry the currency split.
		{ key: "accounting_income_in_period", value: Math.round(num(cashflow?.income) / 100) },
		{ key: "accounting_expense_in_period", value: Math.round(num(cashflow?.expense) / 100) },
	];
	data.series = (byStatus ?? []).slice(0, 10).map((entry) => ({ label: String(entry.label ?? ""), value: num(entry.value) }));
	data.rows = (unpaidByCurrency ?? []).map((entry) => ({
		label: `unpaid ${String(entry.currency ?? "")}`,
		value: (num(entry.total_minor) / 100).toFixed(2),
	}));
	return data;
}

async function instanceData(
	db: DashboardsDb,
	widget: DashboardWidget,
	days: number,
	nowMs: number,
): Promise<WidgetData> {
	const sinceSec = Math.floor((nowMs - days * 86_400_000) / 1000);
	const users = await queryFirst<{ total: number; admins: number; disabled: number; recent: number }>(
		db,
		`SELECT COUNT(*) AS total,
			SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admins,
			SUM(CASE WHEN disabled IS TRUE THEN 1 ELSE 0 END) AS disabled,
			SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS recent
		 FROM users WHERE deleted_at IS NULL`,
		[sinceSec],
	);
	if (users === undefined) return emptyWidgetData(widget, "source_missing");
	const modules = await queryAll<{ module_id: string; enabled: number }>(
		db,
		"SELECT module_id, enabled FROM ep_workspace_modules ORDER BY module_id ASC LIMIT 100",
		[],
	);
	const drive = await queryFirst<{ bytes: number; files: number }>(
		db,
		"SELECT SUM(CASE WHEN kind = 'file' AND trashed_at IS NULL THEN size ELSE 0 END) AS bytes, SUM(CASE WHEN kind = 'file' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS files FROM drive_items",
		[],
	);
	const enabledModules = (modules ?? []).filter((entry) => num(entry.enabled) === 1);
	const data = emptyWidgetData(widget);
	data.stats = [
		{ key: "users_total", value: num(users?.total) },
		{ key: "users_admins", value: num(users?.admins) },
		{ key: "users_disabled", value: num(users?.disabled) },
		{ key: "users_new_in_period", value: num(users?.recent) },
		{ key: "modules_enabled", value: enabledModules.length },
		{ key: "storage_bytes", value: num(drive?.bytes), unit: "bytes" },
		{ key: "files", value: num(drive?.files) },
	];
	data.series = [
		{ label: "users", value: num(users?.total) },
		{ label: "admins", value: num(users?.admins) },
		{ label: "disabled", value: num(users?.disabled) },
		{ label: "modules_enabled", value: enabledModules.length },
	];
	data.rows = (modules ?? []).map((entry) => ({
		label: String(entry.module_id),
		value: num(entry.enabled) === 1 ? "on" : "off",
	}));
	return data;
}


/** Every widget kind exactly once — the service dispatches through this. */
export const WIDGET_PROVIDERS: Record<WidgetKind, WidgetProvider> = {
	tasks: { kind: "tasks", moduleId: null, compute: (ctx) => tasksData(ctx.db, ctx.widget, ctx.users, ctx.days, ctx.nowMs) },
	calendar: { kind: "calendar", moduleId: null, compute: (ctx) => calendarData(ctx.db, ctx.widget, ctx.users, ctx.days, ctx.nowMs) },
	drive: { kind: "drive", moduleId: null, compute: (ctx) => driveData(ctx.db, ctx.widget, ctx.users) },
	forms: { kind: "forms", moduleId: null, compute: (ctx) => formsData(ctx.db, ctx.actor, ctx.widget, ctx.users, ctx.days, ctx.nowMs) },
	ai_usage: { kind: "ai_usage", moduleId: null, compute: (ctx) => aiUsageData(ctx.db, ctx.widget, ctx.users, ctx.days, ctx.nowMs) },
	tables: { kind: "tables", moduleId: null, compute: (ctx) => tablesData(ctx.db, ctx.actor, ctx.widget, ctx.users, ctx.days, ctx.nowMs) },
	crm: { kind: "crm", moduleId: "crm", compute: (ctx) => crmData(ctx.db, ctx.actor, ctx.widget) },
	warehouse: { kind: "warehouse", moduleId: "warehouse", compute: (ctx) => warehouseData(ctx.db, ctx.actor, ctx.widget, ctx.days, ctx.nowMs) },
	accounting: { kind: "accounting", moduleId: "accounting", compute: (ctx) => accountingData(ctx.db, ctx.actor, ctx.widget, ctx.days, ctx.nowMs) },
	instance: { kind: "instance", moduleId: null, compute: (ctx) => instanceData(ctx.db, ctx.widget, ctx.days, ctx.nowMs) },
};

export const widgetProvider = (kind: WidgetKind): WidgetProvider => WIDGET_PROVIDERS[kind];
