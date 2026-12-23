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

import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	DASHBOARDS_LIMITS,
	dashboardsRoleAtLeast,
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
import { scopeUsers, widgetProvider } from "./widget-providers";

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
		return await widgetProvider(widget.kind).compute({ db, actor, dashboard, widget, users, days, nowMs });
	} catch {
		return emptyWidgetData(widget, "source_missing");
	}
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
