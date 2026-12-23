/*
 * OpenDashboards core model (pure, no imports, so node:test can load it
 * directly and the client pages reuse the same validation).
 *
 * Access model (David, 2026-12-21): the module is off by default and only an
 * admin switches it on. Dashboards are aimed mainly at admins — a dashboard
 * or widget with the "instance" scope (whole-instance data, the instance
 * overview widget) is admin-only and answers non-admins with an empty,
 * explained widget instead of data. Signed-in non-admins may still keep
 * "personal" dashboards (their own data — a personal widget always shows
 * the *viewer's* own numbers, even on a shared dashboard) and "team"
 * dashboards (aggregate counts over the dashboard's owner + members, never
 * titles or other detail). Sharing a dashboard (viewer/editor) never widens
 * what data a widget may read: the scope rules above apply per viewer.
 *
 * A dashboard holds widgets; a widget is one data source (kind) plus a
 * config: scope, chart shape, look-back window and, for forms/tables, an
 * optional pinned form/table id (access to it is re-checked per viewer).
 */

export const DASHBOARD_SCOPES = ["personal", "team", "instance"] as const;
export type DashboardScope = (typeof DASHBOARD_SCOPES)[number];

export const WIDGET_KINDS = [
	"tasks",
	"calendar",
	"drive",
	"forms",
	"ai_usage",
	"tables",
	"crm",
	"warehouse",
	"accounting",
	"instance",
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export type DashboardStarterTemplate = {
	id: string;
	nameEn: string;
	nameCs: string;
	descriptionEn: string;
	descriptionCs: string;
	scope: DashboardScope;
	widgets: { kind: WidgetKind; title: string; chart: WidgetChart; days: number }[];
};

export const DASHBOARD_STARTER_TEMPLATES: readonly DashboardStarterTemplate[] = [
	{
		id: "sales-crm",
		nameEn: "Sales & CRM",
		nameCs: "Obchod & CRM",
		descriptionEn: "Pipeline stages, open tickets, and upcoming tasks.",
		descriptionCs: "Obchodní příležitosti podle fází, otevřené tickety a úkoly.",
		scope: "team",
		widgets: [
			{ kind: "crm", title: "CRM Pipeline & Tickets", chart: "bar", days: 30 },
			{ kind: "tasks", title: "Tasks", chart: "stat", days: 30 },
		],
	},
	{
		id: "warehouse-ops",
		nameEn: "Warehouse Operations",
		nameCs: "Provoz skladu",
		descriptionEn: "Stock levels, low-stock alerts, and recent movements.",
		descriptionCs: "Stav skladu, upozornění na minimum a poslední pohyby.",
		scope: "team",
		widgets: [
			{ kind: "warehouse", title: "Warehouse Overview", chart: "bar", days: 30 },
			{ kind: "tasks", title: "Warehouse Tasks", chart: "stat", days: 14 },
		],
	},
	{
		id: "admin-company",
		nameEn: "Company & Instance (Admin)",
		nameCs: "Firma & Instance (Admin)",
		descriptionEn: "Users, enabled modules, storage, CRM, and warehouse KPIs.",
		descriptionCs: "Uživatelé, zapnuté moduly, úložiště, CRM a skladové KPI.",
		scope: "instance",
		widgets: [
			{ kind: "instance", title: "Instance Overview", chart: "stat", days: 30 },
			{ kind: "crm", title: "CRM Overview", chart: "bar", days: 30 },
			{ kind: "warehouse", title: "Warehouse Overview", chart: "bar", days: 30 },
			{ kind: "accounting", title: "Accounting Overview", chart: "bar", days: 30 },
			{ kind: "ai_usage", title: "AI Usage", chart: "line", days: 30 },
		],
	},
];

export const WIDGET_CHARTS = ["bar", "line", "pie", "stat", "table"] as const;
export type WidgetChart = (typeof WIDGET_CHARTS)[number];

export type DashboardsRole = "owner" | "editor" | "viewer";
const ROLE_RANK: Record<DashboardsRole, number> = { viewer: 1, editor: 2, owner: 3 };
export const dashboardsRoleAtLeast = (role: DashboardsRole | null | undefined, minimum: DashboardsRole) =>
	!!role && ROLE_RANK[role] >= ROLE_RANK[minimum];

export const DASHBOARDS_LIMITS = {
	dashboardsPerUser: 100,
	widgetsPerDashboard: 48,
	membersPerDashboard: 200,
	nameMax: 200,
	descriptionMax: 1000,
	titleMax: 200,
	seriesMax: 31,
	rowsMax: 50,
} as const;

export type WidgetConfig = {
	scope: DashboardScope;
	chart: WidgetChart;
	/** Look-back / look-ahead window in days, 1..366. */
	days: number;
	/** forms: pin one form; tables: pin one table. Null = all accessible. */
	sourceId: string | null;
};

export type DashboardWidget = {
	id: string;
	dashboardId: string;
	kind: WidgetKind;
	title: string;
	config: WidgetConfig;
	sortOrder: number;
	createdAt: number;
	updatedAt: number;
};

export type WidgetSeriesPoint = { label: string; value: number };
export type WidgetStat = { key: string; value: number; unit?: "count" | "bytes" | "usd_micros" | "tokens" };

/**
 * What a widget computed for one viewer. `unavailable` is a machine reason
 * ("admin_only", "source_missing", "source_forbidden") the UI localises;
 * the numbers are then empty — never another scope's data as a fallback.
 */
export type WidgetData = {
	widgetId: string;
	kind: WidgetKind;
	scope: DashboardScope;
	stats: WidgetStat[];
	series: WidgetSeriesPoint[];
	rows: { label: string; value: string }[];
	unavailable: string | null;
};

export const emptyWidgetData = (widget: DashboardWidget, unavailable: string | null = null): WidgetData => ({
	widgetId: widget.id,
	kind: widget.kind,
	scope: widget.config.scope,
	stats: [],
	series: [],
	rows: [],
	unavailable,
});

/** The instance scope and the instance widget are admin-only, whoever owns the dashboard. */
export function widgetNeedsAdmin(kind: WidgetKind, scope: DashboardScope): boolean {
	return kind === "instance" || scope === "instance";
}

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

const cleanText = (value: unknown, max: number): string =>
	typeof value === "string" ? value.trim().slice(0, max) : "";

export function validateDashboardInput(input: {
	name?: unknown;
	description?: unknown;
	scope?: unknown;
}): Valid<{ name: string; description: string; scope: DashboardScope }> {
	const name = cleanText(input.name, DASHBOARDS_LIMITS.nameMax);
	if (!name) return { ok: false, error: "A dashboard name is required" };
	const scope = input.scope === undefined ? "personal" : input.scope;
	if (!(DASHBOARD_SCOPES as readonly unknown[]).includes(scope)) {
		return { ok: false, error: 'Scope must be "personal", "team" or "instance"' };
	}
	return {
		ok: true,
		value: {
			name,
			description: cleanText(input.description, DASHBOARDS_LIMITS.descriptionMax),
			scope: scope as DashboardScope,
		},
	};
}

export function validateWidgetInput(input: {
	kind?: unknown;
	title?: unknown;
	config?: unknown;
}): Valid<{ kind: WidgetKind; title: string; config: WidgetConfig }> {
	if (!(WIDGET_KINDS as readonly unknown[]).includes(input.kind)) {
		return { ok: false, error: `Widget kind must be one of: ${WIDGET_KINDS.join(", ")}` };
	}
	const kind = input.kind as WidgetKind;
	const raw = (input.config && typeof input.config === "object" && !Array.isArray(input.config)
		? input.config
		: {}) as Record<string, unknown>;
	const scope = raw.scope === undefined ? (kind === "instance" ? "instance" : "personal") : raw.scope;
	if (!(DASHBOARD_SCOPES as readonly unknown[]).includes(scope)) {
		return { ok: false, error: 'Widget scope must be "personal", "team" or "instance"' };
	}
	if (kind === "instance" && scope !== "instance") {
		return { ok: false, error: "The instance overview widget only has the instance scope" };
	}
	const chart = raw.chart === undefined ? "bar" : raw.chart;
	if (!(WIDGET_CHARTS as readonly unknown[]).includes(chart)) {
		return { ok: false, error: `Chart must be one of: ${WIDGET_CHARTS.join(", ")}` };
	}
	const daysRaw = raw.days === undefined ? 30 : Number(raw.days);
	if (!Number.isInteger(daysRaw) || daysRaw < 1 || daysRaw > 366) {
		return { ok: false, error: "Days must be a whole number between 1 and 366" };
	}
	const sourceId = raw.sourceId === undefined || raw.sourceId === null || raw.sourceId === ""
		? null
		: cleanText(raw.sourceId, 191) || null;
	if (sourceId && kind !== "forms" && kind !== "tables") {
		return { ok: false, error: "Only forms and tables widgets can pin a source" };
	}
	return {
		ok: true,
		value: {
			kind,
			title: cleanText(input.title, DASHBOARDS_LIMITS.titleMax),
			config: { scope: scope as DashboardScope, chart: chart as WidgetChart, days: daysRaw, sourceId },
		},
	};
}

export function parseWidgetConfig(json: string | null | undefined, kind: WidgetKind): WidgetConfig {
	let parsed: unknown = null;
	try {
		parsed = json ? JSON.parse(json) : null;
	} catch {
		parsed = null;
	}
	const result = validateWidgetInput({ kind, config: parsed ?? {} });
	// A stored config that no longer validates falls back to the safest
	// reading of that widget (personal scope), never to a wider one.
	return result.ok
		? result.value.config
		: { scope: kind === "instance" ? "instance" : "personal", chart: "bar", days: 30, sourceId: null };
}

/* ------------------------------------------------------------ report mail */

export const REPORT_FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

export type ReportSettingInput = {
	enabled: boolean;
	frequency: ReportFrequency;
	/** UTC hour 0..23 the report goes out at (first sweep at/after it). */
	hourUtc: number;
	/** Weekly: 0=Sunday..6. Monthly: day of month 1..28. */
	day: number;
};

export function validateReportInput(input: {
	enabled?: unknown;
	frequency?: unknown;
	hourUtc?: unknown;
	day?: unknown;
}): Valid<ReportSettingInput> {
	if (typeof input.enabled !== "boolean") return { ok: false, error: "enabled must be true or false" };
	const frequency = input.frequency === undefined ? "weekly" : input.frequency;
	if (!(REPORT_FREQUENCIES as readonly unknown[]).includes(frequency)) {
		return { ok: false, error: 'Frequency must be "daily", "weekly" or "monthly"' };
	}
	const hourUtc = input.hourUtc === undefined ? 7 : Number(input.hourUtc);
	if (!Number.isInteger(hourUtc) || hourUtc < 0 || hourUtc > 23) {
		return { ok: false, error: "Hour must be a whole number between 0 and 23 (UTC)" };
	}
	const dayDefault = frequency === "monthly" ? 1 : 1;
	const day = input.day === undefined ? dayDefault : Number(input.day);
	const dayMax = frequency === "monthly" ? 28 : 6;
	if (!Number.isInteger(day) || day < (frequency === "monthly" ? 1 : 0) || day > dayMax) {
		return {
			ok: false,
			error: frequency === "monthly"
				? "Day of month must be between 1 and 28"
				: "Weekday must be between 0 (Sunday) and 6 (Saturday)",
		};
	}
	return { ok: true, value: { enabled: input.enabled, frequency: frequency as ReportFrequency, hourUtc, day } };
}

/**
 * Next scheduled send strictly after `fromMs`, in UTC. The sweep runs every
 * few minutes and sends settings whose next_run_at has passed, then stores
 * the following slot — so a missed slot (server down) sends once, late,
 * instead of once per missed day.
 */
export function nextReportRun(setting: Pick<ReportSettingInput, "frequency" | "hourUtc" | "day">, fromMs: number): number {
	const from = new Date(fromMs);
	const candidate = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), setting.hourUtc, 0, 0, 0));
	if (setting.frequency === "daily") {
		if (candidate.getTime() <= fromMs) candidate.setUTCDate(candidate.getUTCDate() + 1);
		return candidate.getTime();
	}
	if (setting.frequency === "weekly") {
		let add = (setting.day - candidate.getUTCDay() + 7) % 7;
		if (add === 0 && candidate.getTime() <= fromMs) add = 7;
		candidate.setUTCDate(candidate.getUTCDate() + add);
		return candidate.getTime();
	}
	// monthly, day capped at 28 so every month has the slot
	candidate.setUTCDate(setting.day);
	if (candidate.getTime() <= fromMs) {
		candidate.setUTCMonth(candidate.getUTCMonth() + 1);
		candidate.setUTCDate(setting.day);
	}
	return candidate.getTime();
}

/* ----------------------------------------------------------------- export */

const csvCell = (value: string | number): string => {
	const text = String(value);
	return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** One CSV for a whole dashboard: a section per widget (stats, series, rows). */
export function dashboardToCsv(
	dashboardName: string,
	widgets: DashboardWidget[],
	data: WidgetData[],
): string {
	const lines: string[] = [`Dashboard,${csvCell(dashboardName)}`, ""];
	const byId = new Map(data.map((entry) => [entry.widgetId, entry]));
	for (const widget of widgets) {
		const entry = byId.get(widget.id);
		lines.push(`Widget,${csvCell(widget.title || widget.kind)},${csvCell(widget.kind)},${csvCell(widget.config.scope)}`);
		if (!entry || entry.unavailable) {
			lines.push(`Unavailable,${csvCell(entry?.unavailable ?? "no_data")}`, "");
			continue;
		}
		for (const stat of entry.stats) lines.push(`Stat,${csvCell(stat.key)},${csvCell(stat.value)}`);
		for (const point of entry.series) lines.push(`Series,${csvCell(point.label)},${csvCell(point.value)}`);
		for (const row of entry.rows) lines.push(`Row,${csvCell(row.label)},${csvCell(row.value)}`);
		lines.push("");
	}
	return lines.join("\n");
}

/** Plain-text report body (the mail seam sends text + simple HTML). */
export function dashboardReportText(
	dashboardName: string,
	widgets: DashboardWidget[],
	data: WidgetData[],
): string {
	const byId = new Map(data.map((entry) => [entry.widgetId, entry]));
	const lines: string[] = [dashboardName, ""];
	for (const widget of widgets) {
		const entry = byId.get(widget.id);
		lines.push(`## ${widget.title || widget.kind} (${widget.kind}, ${widget.config.scope})`);
		if (!entry || entry.unavailable) {
			lines.push(`- unavailable: ${entry?.unavailable ?? "no_data"}`);
		} else {
			for (const stat of entry.stats) lines.push(`- ${stat.key}: ${stat.value}`);
			for (const point of entry.series) lines.push(`- ${point.label}: ${point.value}`);
			for (const row of entry.rows) lines.push(`- ${row.label}: ${row.value}`);
			if (!entry.stats.length && !entry.series.length && !entry.rows.length) lines.push("- (no data)");
		}
		lines.push("");
	}
	return lines.join("\n");
}

/**
 * Widget suggestions for the assistant / empty state: what a dashboard of
 * this scope usually starts with. Admins get the instance set, everyone
 * else personal/team only — the suggestion never proposes data the user
 * may not read.
 */
export function suggestWidgets(scope: DashboardScope, isAdmin: boolean): { kind: WidgetKind; config: WidgetConfig }[] {
	const make = (kind: WidgetKind, chart: WidgetChart, days: number, widgetScope: DashboardScope = scope) => ({
		kind,
		config: { scope: widgetScope, chart, days, sourceId: null },
	});
	if (scope === "instance") {
		if (!isAdmin) return [];
		return [
			make("instance", "stat", 30),
			make("ai_usage", "line", 30),
			make("drive", "bar", 30),
			make("tasks", "bar", 30),
			make("forms", "bar", 30),
		];
	}
	return [
		make("tasks", "bar", 30),
		make("calendar", "line", 14),
		make("drive", "stat", 30),
		make("forms", "bar", 30),
		make("tables", "bar", 30),
		make("ai_usage", "line", 30),
	];
}

/** Day buckets (UTC, YYYY-MM-DD) for the last `days` days ending today, oldest first. */
export function dayBuckets(days: number, nowMs: number): string[] {
	const out: string[] = [];
	const today = new Date(nowMs);
	const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - (days - 1) * 86_400_000;
	for (let i = 0; i < days; i += 1) {
		out.push(new Date(start + i * 86_400_000).toISOString().slice(0, 10));
	}
	return out;
}

export const dayKeyOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
