/*
 * OpenDashboards service: every actor-facing operation with its permission
 * check. Routes (session UI), the assistant tools and the report sweep all
 * go through here, so the scope rules cannot drift between surfaces.
 *
 * Access model (see core.ts): a dashboard the actor has no role on answers
 * 404, exactly like one that does not exist. Viewers read, editors edit
 * widgets, only the owner manages members and deletes the dashboard.
 * Creating/editing an instance-scope dashboard or widget needs an admin;
 * reading instance data needs an admin at read time, whoever owns it, so
 * sharing an instance dashboard with a non-admin never leaks instance
 * numbers. Personal widgets always compute over the viewer's own data,
 * team widgets over aggregate counts of owner + members.
 */

import { ensureOnce } from "@/lib/ensure-once";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { hasModuleAccess } from "@/lib/workspace/module-access";
import {
	DASHBOARDS_LIMITS,
	dashboardsRoleAtLeast,
	dayBuckets,
	dayKeyOf,
	emptyWidgetData,
	nextReportRun,
	parseWidgetConfig,
	suggestWidgets,
	validateDashboardInput,
	validateReportInput,
	validateWidgetInput,
	widgetNeedsAdmin,
	WIDGET_KINDS,
	type DashboardScope,
	type DashboardWidget,
	type DashboardsRole,
	type ReportFrequency,
	type ReportSettingInput,
	type WidgetData,
	type WidgetKind,
} from "./core";
import {
	ensureDashboardsTables,
	type DashboardRow,
	type DashboardsDb,
	type ReportRow,
	type WidgetRow,
} from "./store";

export class DashboardsError extends Error {
	constructor(
		message: string,
		readonly status: number = 400,
	) {
		super(message);
	}
}

export type DashboardsActor = { id: string; email: string; name?: string | null; role: string };
export const actorIsAdmin = (actor: DashboardsActor) => actor.role === "admin";

export type DashboardSummary = {
	id: string;
	name: string;
	description: string;
	scope: DashboardScope;
	ownerId: string;
	role: DashboardsRole;
	widgetCount: number;
	createdAt: number;
	updatedAt: number;
};

export type DashboardMember = { userId: string; email: string; name: string; role: "editor" | "viewer" };

export type DashboardDetail = {
	dashboard: DashboardSummary;
	widgets: DashboardWidget[];
	data: WidgetData[];
	members: DashboardMember[];
};

export type ReportSetting = ReportSettingInput & {
	nextRunAt: number | null;
	lastSentAt: number | null;
};

const toWidget = (row: WidgetRow): DashboardWidget => {
	const kind = (WIDGET_KINDS as readonly string[]).includes(row.kind) ? (row.kind as WidgetKind) : "tasks";
	return {
		id: row.id,
		dashboardId: row.dashboard_id,
		kind,
		title: row.title ?? "",
		config: parseWidgetConfig(row.config_json, kind),
		sortOrder: Number(row.sort_order),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
};

async function roleOnDashboard(db: DashboardsDb, dashboard: DashboardRow, userId: string): Promise<DashboardsRole | null> {
	if (dashboard.owner_id === userId) return "owner";
	const member = await db
		.prepare("SELECT role FROM ep_dashboard_members WHERE dashboard_id = ? AND user_id = ? LIMIT 1")
		.bind(dashboard.id, userId)
		.first<{ role: string }>();
	return member?.role === "editor" ? "editor" : member ? "viewer" : null;
}

async function requireDashboard(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	minimum: DashboardsRole,
): Promise<{ dashboard: DashboardRow; role: DashboardsRole }> {
	await ensureDashboardsTables(db);
	const dashboard = await db
		.prepare("SELECT * FROM ep_dashboards WHERE id = ? LIMIT 1")
		.bind(dashboardId)
		.first<DashboardRow>();
	const role = dashboard ? await roleOnDashboard(db, dashboard, actor.id) : null;
	if (!dashboard || !role) throw new DashboardsError("Dashboard not found", 404);
	if (!dashboardsRoleAtLeast(role, minimum)) throw new DashboardsError("You do not have permission to do that", 403);
	return { dashboard, role };
}

async function widgetsOf(db: DashboardsDb, dashboardId: string): Promise<DashboardWidget[]> {
	const { results } = await db
		.prepare(
			"SELECT * FROM ep_dashboard_widgets WHERE dashboard_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT ?",
		)
		.bind(dashboardId, DASHBOARDS_LIMITS.widgetsPerDashboard)
		.all<WidgetRow>();
	return (results ?? []).map(toWidget);
}

async function membersOf(db: DashboardsDb, dashboardId: string): Promise<DashboardMember[]> {
	const { results } = await db
		.prepare(
			`SELECT m.user_id AS userId, m.role AS role, u.email AS email, u.name AS name
			 FROM ep_dashboard_members m JOIN users u ON u.id = m.user_id
			 WHERE m.dashboard_id = ? ORDER BY u.email ASC LIMIT ?`,
		)
		.bind(dashboardId, DASHBOARDS_LIMITS.membersPerDashboard)
		.all<{ userId: string; role: string; email: string; name: string }>();
	return (results ?? []).map((row) => ({
		userId: row.userId,
		email: row.email,
		name: row.name,
		role: row.role === "editor" ? "editor" : "viewer",
	}));
}

const summary = (row: DashboardRow, role: DashboardsRole, widgetCount: number): DashboardSummary => ({
	id: row.id,
	name: row.name,
	description: row.description ?? "",
	scope: (["personal", "team", "instance"].includes(row.scope) ? row.scope : "personal") as DashboardScope,
	ownerId: row.owner_id,
	role,
	widgetCount,
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

/* ---------------------------------------------------------------- dashboards */

export async function listDashboards(db: DashboardsDb, actor: DashboardsActor): Promise<DashboardSummary[]> {
	await ensureDashboardsTables(db);
	const { results } = await db
		.prepare(
			`SELECT d.*, (SELECT COUNT(*) FROM ep_dashboard_widgets w WHERE w.dashboard_id = d.id) AS widget_count
			 FROM ep_dashboards d
			 WHERE d.owner_id = ? OR d.id IN (SELECT dashboard_id FROM ep_dashboard_members WHERE user_id = ?)
			 ORDER BY d.updated_at DESC LIMIT ?`,
		)
		.bind(actor.id, actor.id, DASHBOARDS_LIMITS.dashboardsPerUser)
		.all<DashboardRow & { widget_count: number }>();
	const out: DashboardSummary[] = [];
	for (const row of results ?? []) {
		const role = await roleOnDashboard(db, row, actor.id);
		if (role) out.push(summary(row, role, Number(row.widget_count ?? 0)));
	}
	return out;
}

export async function createDashboard(
	db: DashboardsDb,
	actor: DashboardsActor,
	input: { name?: unknown; description?: unknown; scope?: unknown; withSuggestedWidgets?: unknown },
): Promise<DashboardSummary> {
	const validated = validateDashboardInput(input);
	if (!validated.ok) throw new DashboardsError(validated.error);
	if (validated.value.scope === "instance" && !actorIsAdmin(actor)) {
		throw new DashboardsError("Instance dashboards are for administrators", 403);
	}
	await ensureDashboardsTables(db);
	const owned = await db
		.prepare("SELECT COUNT(*) AS n FROM ep_dashboards WHERE owner_id = ?")
		.bind(actor.id)
		.first<{ n: number }>();
	if (Number(owned?.n ?? 0) >= DASHBOARDS_LIMITS.dashboardsPerUser) {
		throw new DashboardsError("Dashboard limit reached");
	}
	const now = Date.now();
	const row: DashboardRow = {
		id: newId("dash"),
		owner_id: actor.id,
		name: validated.value.name,
		description: validated.value.description,
		scope: validated.value.scope,
		created_at: now,
		updated_at: now,
	};
	await db
		.prepare(
			"INSERT INTO ep_dashboards (id, owner_id, name, description, scope, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(row.id, row.owner_id, row.name, row.description, row.scope, now, now)
		.run();
	if (input.withSuggestedWidgets === true) {
		const suggestions = suggestWidgets(validated.value.scope, actorIsAdmin(actor));
		for (const [index, suggestion] of suggestions.entries()) {
			await insertWidget(db, row.id, suggestion.kind, "", suggestion.config, index, now);
		}
	}
	return summary(row, "owner", input.withSuggestedWidgets === true ? suggestWidgets(validated.value.scope, actorIsAdmin(actor)).length : 0);
}

export async function updateDashboard(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	input: { name?: unknown; description?: unknown; scope?: unknown },
): Promise<DashboardSummary> {
	const { dashboard, role } = await requireDashboard(db, actor, dashboardId, "editor");
	const validated = validateDashboardInput({
		name: input.name === undefined ? dashboard.name : input.name,
		description: input.description === undefined ? dashboard.description : input.description,
		scope: input.scope === undefined ? dashboard.scope : input.scope,
	});
	if (!validated.ok) throw new DashboardsError(validated.error);
	if (validated.value.scope === "instance" && !actorIsAdmin(actor)) {
		throw new DashboardsError("Instance dashboards are for administrators", 403);
	}
	const now = Date.now();
	await db
		.prepare("UPDATE ep_dashboards SET name = ?, description = ?, scope = ?, updated_at = ? WHERE id = ?")
		.bind(validated.value.name, validated.value.description, validated.value.scope, now, dashboardId)
		.run();
	const widgets = await widgetsOf(db, dashboardId);
	return summary(
		{ ...dashboard, name: validated.value.name, description: validated.value.description, scope: validated.value.scope, updated_at: now },
		role,
		widgets.length,
	);
}

export async function deleteDashboard(db: DashboardsDb, actor: DashboardsActor, dashboardId: string): Promise<void> {
	await requireDashboard(db, actor, dashboardId, "owner");
	await db.prepare("DELETE FROM ep_dashboard_widgets WHERE dashboard_id = ?").bind(dashboardId).run();
	await db.prepare("DELETE FROM ep_dashboard_members WHERE dashboard_id = ?").bind(dashboardId).run();
	await db.prepare("DELETE FROM ep_dashboard_reports WHERE dashboard_id = ?").bind(dashboardId).run();
	await db.prepare("DELETE FROM ep_dashboards WHERE id = ?").bind(dashboardId).run();
}

export async function getDashboardDetail(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	nowMs: number = Date.now(),
): Promise<DashboardDetail> {
	const { dashboard, role } = await requireDashboard(db, actor, dashboardId, "viewer");
	const widgets = await widgetsOf(db, dashboardId);
	const [data, members] = await Promise.all([
		computeWidgetsData(db, actor, dashboard, widgets, nowMs),
		membersOf(db, dashboardId),
	]);
	return { dashboard: summary(dashboard, role, widgets.length), widgets, data, members };
}

/* ------------------------------------------------------------------- widgets */

async function insertWidget(
	db: DashboardsDb,
	dashboardId: string,
	kind: WidgetKind,
	title: string,
	config: DashboardWidget["config"],
	sortOrder: number,
	now: number,
): Promise<DashboardWidget> {
	const widget: DashboardWidget = {
		id: newId("widget"),
		dashboardId,
		kind,
		title,
		config,
		sortOrder,
		createdAt: now,
		updatedAt: now,
	};
	await db
		.prepare(
			"INSERT INTO ep_dashboard_widgets (id, dashboard_id, kind, title, config_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(widget.id, dashboardId, kind, title, JSON.stringify(config), sortOrder, now, now)
		.run();
	return widget;
}

export async function addWidget(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	input: { kind?: unknown; title?: unknown; config?: unknown },
): Promise<DashboardWidget> {
	await requireDashboard(db, actor, dashboardId, "editor");
	const validated = validateWidgetInput(input);
	if (!validated.ok) throw new DashboardsError(validated.error);
	if (widgetNeedsAdmin(validated.value.kind, validated.value.config.scope) && !actorIsAdmin(actor)) {
		throw new DashboardsError("Instance widgets are for administrators", 403);
	}
	const existing = await widgetsOf(db, dashboardId);
	if (existing.length >= DASHBOARDS_LIMITS.widgetsPerDashboard) throw new DashboardsError("Widget limit reached");
	const now = Date.now();
	const widget = await insertWidget(
		db,
		dashboardId,
		validated.value.kind,
		validated.value.title,
		validated.value.config,
		existing.length,
		now,
	);
	await touchDashboard(db, dashboardId, now);
	return widget;
}

export async function updateWidget(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	widgetId: string,
	input: { kind?: unknown; title?: unknown; config?: unknown; sortOrder?: unknown },
): Promise<DashboardWidget> {
	await requireDashboard(db, actor, dashboardId, "editor");
	const current = (await widgetsOf(db, dashboardId)).find((widget) => widget.id === widgetId);
	if (!current) throw new DashboardsError("Widget not found", 404);
	const validated = validateWidgetInput({
		kind: input.kind === undefined ? current.kind : input.kind,
		title: input.title === undefined ? current.title : input.title,
		config: input.config === undefined ? current.config : input.config,
	});
	if (!validated.ok) throw new DashboardsError(validated.error);
	if (widgetNeedsAdmin(validated.value.kind, validated.value.config.scope) && !actorIsAdmin(actor)) {
		throw new DashboardsError("Instance widgets are for administrators", 403);
	}
	const sortOrder = input.sortOrder === undefined ? current.sortOrder : Number(input.sortOrder);
	if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > DASHBOARDS_LIMITS.widgetsPerDashboard) {
		throw new DashboardsError("Sort order must be a whole number within the widget limit");
	}
	const now = Date.now();
	await db
		.prepare(
			"UPDATE ep_dashboard_widgets SET kind = ?, title = ?, config_json = ?, sort_order = ?, updated_at = ? WHERE id = ? AND dashboard_id = ?",
		)
		.bind(validated.value.kind, validated.value.title, JSON.stringify(validated.value.config), sortOrder, now, widgetId, dashboardId)
		.run();
	await touchDashboard(db, dashboardId, now);
	return { ...current, ...validated.value, sortOrder, updatedAt: now };
}

export async function deleteWidget(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	widgetId: string,
): Promise<void> {
	await requireDashboard(db, actor, dashboardId, "editor");
	await db
		.prepare("DELETE FROM ep_dashboard_widgets WHERE id = ? AND dashboard_id = ?")
		.bind(widgetId, dashboardId)
		.run();
	await touchDashboard(db, dashboardId, Date.now());
}

const touchDashboard = (db: DashboardsDb, dashboardId: string, now: number) =>
	db.prepare("UPDATE ep_dashboards SET updated_at = ? WHERE id = ?").bind(now, dashboardId).run();

/* ------------------------------------------------------------------- sharing */

export async function shareDashboard(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	input: { email?: unknown; role?: unknown },
): Promise<DashboardMember[]> {
	const { dashboard } = await requireDashboard(db, actor, dashboardId, "owner");
	const email = typeof input.email === "string" ? input.email.trim() : "";
	if (!email) throw new DashboardsError("An email address is required");
	const role = input.role === "editor" ? "editor" : input.role === "viewer" ? "viewer" : null;
	if (!role) throw new DashboardsError('Role must be "viewer" or "editor"');
	const user = await db
		.prepare("SELECT id FROM users WHERE lower(email) = lower(?) AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1")
		.bind(email)
		.first<{ id: string }>();
	if (!user) throw new DashboardsError("No workspace account with that email", 404);
	if (user.id === dashboard.owner_id) throw new DashboardsError("The owner already has full access");
	const existing = await db
		.prepare("SELECT user_id FROM ep_dashboard_members WHERE dashboard_id = ? AND user_id = ? LIMIT 1")
		.bind(dashboardId, user.id)
		.first<{ user_id: string }>();
	if (existing) {
		await db
			.prepare("UPDATE ep_dashboard_members SET role = ? WHERE dashboard_id = ? AND user_id = ?")
			.bind(role, dashboardId, user.id)
			.run();
	} else {
		const count = await db
			.prepare("SELECT COUNT(*) AS n FROM ep_dashboard_members WHERE dashboard_id = ?")
			.bind(dashboardId)
			.first<{ n: number }>();
		if (Number(count?.n ?? 0) >= DASHBOARDS_LIMITS.membersPerDashboard) {
			throw new DashboardsError("Member limit reached");
		}
		await db
			.prepare("INSERT INTO ep_dashboard_members (dashboard_id, user_id, role, created_at) VALUES (?, ?, ?, ?)")
			.bind(dashboardId, user.id, role, Date.now())
			.run();
	}
	return membersOf(db, dashboardId);
}

export async function unshareDashboard(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	userId: string,
): Promise<DashboardMember[]> {
	await requireDashboard(db, actor, dashboardId, "owner");
	await db
		.prepare("DELETE FROM ep_dashboard_members WHERE dashboard_id = ? AND user_id = ?")
		.bind(dashboardId, userId)
		.run();
	// A removed member's report setting goes with the access: no mail about
	// a dashboard they can no longer open.
	await db
		.prepare("DELETE FROM ep_dashboard_reports WHERE dashboard_id = ? AND user_id = ?")
		.bind(dashboardId, userId)
		.run();
	return membersOf(db, dashboardId);
}

/* ------------------------------------------------------------- report setting */

const toReportSetting = (row: ReportRow | null): ReportSetting => ({
	enabled: row ? Number(row.enabled) === 1 : false,
	frequency: (["daily", "weekly", "monthly"].includes(row?.frequency ?? "")
		? row!.frequency
		: "weekly") as ReportFrequency,
	hourUtc: row ? Number(row.hour_utc) : 7,
	day: row ? Number(row.day) : 1,
	nextRunAt: row?.next_run_at == null ? null : Number(row.next_run_at),
	lastSentAt: row?.last_sent_at == null ? null : Number(row.last_sent_at),
});

export async function getReportSetting(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
): Promise<ReportSetting> {
	await requireDashboard(db, actor, dashboardId, "viewer");
	const row = await db
		.prepare("SELECT * FROM ep_dashboard_reports WHERE dashboard_id = ? AND user_id = ? LIMIT 1")
		.bind(dashboardId, actor.id)
		.first<ReportRow>();
	return toReportSetting(row ?? null);
}

export async function setReportSetting(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	input: { enabled?: unknown; frequency?: unknown; hourUtc?: unknown; day?: unknown },
	nowMs: number = Date.now(),
): Promise<ReportSetting> {
	await requireDashboard(db, actor, dashboardId, "viewer");
	const validated = validateReportInput(input);
	if (!validated.ok) throw new DashboardsError(validated.error);
	const { enabled, frequency, hourUtc, day } = validated.value;
	// Turning reports on schedules the next slot from now; off clears it, so
	// the sweep can never pick a disabled setting up.
	const nextRunAt = enabled ? nextReportRun(validated.value, nowMs) : null;
	const existing = await db
		.prepare("SELECT dashboard_id FROM ep_dashboard_reports WHERE dashboard_id = ? AND user_id = ? LIMIT 1")
		.bind(dashboardId, actor.id)
		.first<{ dashboard_id: string }>();
	if (existing) {
		await db
			.prepare(
				"UPDATE ep_dashboard_reports SET enabled = ?, frequency = ?, hour_utc = ?, day = ?, next_run_at = ?, updated_at = ? WHERE dashboard_id = ? AND user_id = ?",
			)
			.bind(enabled ? 1 : 0, frequency, hourUtc, day, nextRunAt, nowMs, dashboardId, actor.id)
			.run();
	} else {
		await db
			.prepare(
				"INSERT INTO ep_dashboard_reports (dashboard_id, user_id, enabled, frequency, hour_utc, day, next_run_at, last_sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
			)
			.bind(dashboardId, actor.id, enabled ? 1 : 0, frequency, hourUtc, day, nextRunAt, nowMs, nowMs)
			.run();
	}
	return getReportSetting(db, actor, dashboardId);
}

/* ---------------------------------------------------------------- widget data */

type ScopeUsers = { ids: string[] | null }; // null = whole instance (admin checked by caller)

async function scopeUsers(
	db: DashboardsDb,
	actor: DashboardsActor,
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

export async function computeWidgetsData(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboard: DashboardRow,
	widgets: DashboardWidget[],
	nowMs: number = Date.now(),
): Promise<WidgetData[]> {
	const out: WidgetData[] = [];
	for (const widget of widgets) {
		out.push(await computeWidgetData(db, actor, dashboard, widget, nowMs));
	}
	return out;
}

async function computeWidgetData(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboard: DashboardRow,
	widget: DashboardWidget,
	nowMs: number,
): Promise<WidgetData> {
	const { scope, days } = widget.config;
	if (widgetNeedsAdmin(widget.kind, scope) && !actorIsAdmin(actor)) {
		return emptyWidgetData(widget, "admin_only");
	}
	const users = await scopeUsers(db, actor, dashboard, scope);
	try {
		switch (widget.kind) {
			case "tasks":
				return await tasksData(db, widget, users, days, nowMs);
			case "calendar":
				return await calendarData(db, widget, users, days, nowMs);
			case "drive":
				return await driveData(db, widget, users);
			case "forms":
				return await formsData(db, actor, widget, users, days, nowMs);
			case "ai_usage":
				return await aiUsageData(db, widget, users, days, nowMs);
			case "tables":
				return await tablesData(db, actor, widget, users, days, nowMs);
			case "crm":
				return await crmData(db, actor, widget);
			case "warehouse":
				return await warehouseData(db, actor, widget, days, nowMs);
			case "instance":
				return await instanceData(db, widget, days, nowMs);
		}
	} catch {
		return emptyWidgetData(widget, "source_missing");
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
	actor: DashboardsActor,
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
		if (form.owner_id !== actor.id && !actorIsAdmin(actor)) return emptyWidgetData(widget, "source_forbidden");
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
	actor: DashboardsActor,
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
	actor: DashboardsActor,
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
	actor: DashboardsActor,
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
			SUM(CASE WHEN disabled = 1 THEN 1 ELSE 0 END) AS disabled,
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

/* --------------------------------------------------------------------- export */

export async function exportDashboardData(
	db: DashboardsDb,
	actor: DashboardsActor,
	dashboardId: string,
	nowMs: number = Date.now(),
): Promise<{ dashboard: DashboardSummary; widgets: DashboardWidget[]; data: WidgetData[] }> {
	const detail = await getDashboardDetail(db, actor, dashboardId, nowMs);
	return { dashboard: detail.dashboard, widgets: detail.widgets, data: detail.data };
}

/** Module gate shared by the report sweep and tools (routes gate in http.ts). */
export const dashboardsModuleEnabled = (db: DashboardsDb) => isWorkspaceModuleEnabled(db, "dashboards");

export { suggestWidgets };
