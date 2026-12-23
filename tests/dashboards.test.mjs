import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-dashboards-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/dashboards/core.ts"),
		i18n: join(root, "src/lib/dashboards/i18n.ts"),
		service: join(root, "src/lib/dashboards/service.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const service = await import(pathToFileURL(join(dir, "service.mjs")).href);

test("dashboard and widget validation fails closed", () => {
	assert.equal(core.validateDashboardInput({ name: " " }).ok, false);
	assert.equal(core.validateDashboardInput({ name: "X", scope: "everyone" }).ok, false);
	assert.equal(core.validateDashboardInput({ name: "X" }).value.scope, "personal");
	assert.equal(core.validateWidgetInput({ kind: "nope" }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "tasks", config: { scope: "all" } }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "tasks", config: { chart: "radar" } }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "tasks", config: { days: 0 } }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "tasks", config: { days: 367 } }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "tasks", config: { sourceId: "x" } }).ok, false);
	// The instance widget only exists at instance scope.
	assert.equal(core.validateWidgetInput({ kind: "instance", config: { scope: "personal" } }).ok, false);
	assert.equal(core.validateWidgetInput({ kind: "instance" }).value.config.scope, "instance");
	// A corrupted stored config falls back to personal, never wider.
	assert.equal(core.parseWidgetConfig("{broken", "tasks").scope, "personal");
	assert.equal(core.parseWidgetConfig('{"scope":"instance","days":9999}', "tasks").scope, "personal");
});

test("report schedule validation and next-run computation (UTC)", () => {
	assert.equal(core.validateReportInput({ enabled: "yes" }).ok, false);
	assert.equal(core.validateReportInput({ enabled: true, frequency: "hourly" }).ok, false);
	assert.equal(core.validateReportInput({ enabled: true, hourUtc: 24 }).ok, false);
	assert.equal(core.validateReportInput({ enabled: true, frequency: "monthly", day: 29 }).ok, false);
	assert.equal(core.validateReportInput({ enabled: true, frequency: "weekly", day: 7 }).ok, false);
	const monday = Date.UTC(2026, 11, 21, 10, 0); // 2026-12-21 is a Monday
	assert.equal(
		core.nextReportRun({ frequency: "daily", hourUtc: 7, day: 1 }, monday),
		Date.UTC(2026, 11, 22, 7, 0),
	);
	assert.equal(
		core.nextReportRun({ frequency: "daily", hourUtc: 12, day: 1 }, monday),
		Date.UTC(2026, 11, 21, 12, 0),
	);
	assert.equal(
		core.nextReportRun({ frequency: "weekly", hourUtc: 7, day: 1 }, monday),
		Date.UTC(2026, 11, 28, 7, 0),
	);
	assert.equal(
		core.nextReportRun({ frequency: "monthly", hourUtc: 7, day: 1 }, monday),
		Date.UTC(2027, 0, 1, 7, 0),
	);
});

test("suggestions never propose instance data to non-admins", () => {
	assert.deepEqual(core.suggestWidgets("instance", false), []);
	assert.ok(core.suggestWidgets("instance", true).some((s) => s.kind === "instance"));
	assert.ok(core.suggestWidgets("personal", false).every((s) => s.config.scope === "personal"));
});

test("CSV export escapes and marks unavailable widgets", () => {
	const widget = {
		id: "w1", dashboardId: "d1", kind: "tasks", title: 'A, "quoted"',
		config: { scope: "personal", chart: "bar", days: 30, sourceId: null },
		sortOrder: 0, createdAt: 1, updatedAt: 1,
	};
	const csv = core.dashboardToCsv("My, dash", [widget], [
		{ widgetId: "w1", kind: "tasks", scope: "personal", stats: [{ key: "open", value: 3 }], series: [], rows: [], unavailable: null },
	]);
	assert.match(csv, /"My, dash"/);
	assert.match(csv, /Stat,open,3/);
	const blocked = core.dashboardToCsv("D", [widget], [core.emptyWidgetData(widget, "admin_only")]);
	assert.match(blocked, /Unavailable,admin_only/);
});

test("EN and CS strings have identical keys", () => {
	assert.deepEqual(
		Object.keys(i18n.DASHBOARDS_STRINGS.cs).sort(),
		Object.keys(i18n.DASHBOARDS_STRINGS.en).sort(),
	);
	assert.equal(i18n.dashboardsText("cs", "dashboards.scope.instance"), "Celá instance (admin)");
	assert.equal(i18n.dashboardsText("en", "dashboards.widgetsCount", { count: 2 }), "2 widget(s)");
});

function makeDb() {
	const sqlite = new DatabaseSync(":memory:");
	const now = Date.now();
	const today = new Date(now).toISOString().slice(0, 10);
	const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
	sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT DEFAULT 'user', disabled INTEGER DEFAULT 0, deleted_at INTEGER, created_at INTEGER DEFAULT 0);
		CREATE TABLE ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER, updated_at INTEGER);
		CREATE TABLE ep_tasks (id TEXT PRIMARY KEY, user_id TEXT, list_name TEXT, title TEXT, due_date TEXT, completed INTEGER DEFAULT 0, assignee_id TEXT, created_at INTEGER, updated_at INTEGER);
		CREATE TABLE calendar_events (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, starts_at INTEGER, ends_at INTEGER, response_status TEXT);
		CREATE TABLE drive_items (id TEXT PRIMARY KEY, owner_id TEXT, kind TEXT, name TEXT, size INTEGER DEFAULT 0, content_type TEXT, trashed_at INTEGER);
		CREATE TABLE drive_shares (id TEXT PRIMARY KEY, item_id TEXT, user_id TEXT, role TEXT);
		CREATE TABLE ep_forms (id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, trashed_at INTEGER);
		CREATE TABLE ep_form_responses (id TEXT PRIMARY KEY, form_id TEXT, answers_json TEXT, submitted_at INTEGER);
		CREATE TABLE ep_ai_usage_detail (id TEXT PRIMARY KEY, user_id TEXT, module TEXT, provider TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, cost_usd_micros INTEGER, created_at INTEGER);
		CREATE TABLE ep_tables_bases (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, created_at INTEGER, updated_at INTEGER);
		CREATE TABLE ep_tables_members (base_id TEXT, user_id TEXT, role TEXT, created_at INTEGER, PRIMARY KEY (base_id, user_id));
		CREATE TABLE ep_tables_tables (id TEXT PRIMARY KEY, base_id TEXT, name TEXT, sort_order INTEGER, created_at INTEGER, updated_at INTEGER);
		CREATE TABLE ep_tables_records (id TEXT PRIMARY KEY, table_id TEXT, values_json TEXT, created_by TEXT, created_at INTEGER, updated_at INTEGER);
		INSERT INTO users VALUES
			('admin','admin@example.com','Admin','admin',0,NULL,0),
			('u1','owner@example.com','Owner','user',0,NULL,0),
			('u2','viewer@example.com','Viewer','user',0,NULL,0),
			('u3','stranger@example.com','Stranger','user',0,NULL,0);
		INSERT INTO ep_workspace_modules VALUES ('dashboards',1,${now}),('tasks',1,${now});
		INSERT INTO ep_tasks VALUES
			('t1','u1','Work','Owner open','${yesterday}',0,NULL,${now},${now}),
			('t2','u1','Work','Owner done',NULL,1,NULL,${now},${now}),
			('t3','u2','Home','Viewer open','${today}',0,NULL,${now},${now});
		INSERT INTO calendar_events VALUES
			('e1','u1','Meet',${Math.floor(now / 1000) + 3600},${Math.floor(now / 1000) + 7200},NULL),
			('e2','u1','Declined',${Math.floor(now / 1000) + 3600},${Math.floor(now / 1000) + 7200},'declined'),
			('e3','u1','Cancelled',${Math.floor(now / 1000) + 3600},${Math.floor(now / 1000) + 7200},'cancelled');
		INSERT INTO drive_items VALUES
			('d1','u1','file','a.pdf',1000,'application/pdf',NULL),
			('d2','u1','folder','Docs',0,'inode/directory',NULL),
			('d3','u2','file','b.txt',500,'text/plain',NULL),
			('d4','u1','file','trashed.pdf',9999,'application/pdf',${now});
		INSERT INTO drive_shares VALUES ('s1','d1','u2','view'),('s2','d4','u2','view');
		INSERT INTO ep_forms VALUES ('f1','u1','Survey',${now},${now},NULL),('f2','u1','Trashed form',${now},${now},${now});
		INSERT INTO ep_form_responses VALUES ('r1','f1','{}',${now}),('r2','f1','{}',${now}),('r3','f2','{}',${now});
		INSERT INTO ep_ai_usage_detail VALUES ('a1','u1','chat','p','m1',10,5,1234,${now});
		INSERT INTO ep_tables_bases VALUES ('b1','u1','Base',${now},${now});
		INSERT INTO ep_tables_tables VALUES ('tb1','b1','Items',0,${now},${now});
		INSERT INTO ep_tables_records VALUES ('rec1','tb1','{}','u1',${now},${now});
	`);
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => sqlite.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
		run: async () => sqlite.prepare(sql).run(...args),
	});
	return { prepare: (sql) => wrap(sql) };
}

const admin = { id: "admin", email: "admin@example.com", name: "Admin", role: "admin" };
const owner = { id: "u1", email: "owner@example.com", name: "Owner", role: "user" };
const viewer = { id: "u2", email: "viewer@example.com", name: "Viewer", role: "user" };
const stranger = { id: "u3", email: "stranger@example.com", name: "Stranger", role: "user" };

test("service: scopes, sharing and guardrails", async () => {
	const db = makeDb();

	// Instance scope is admin-only to create.
	await assert.rejects(
		() => service.createDashboard(db, owner, { name: "Inst", scope: "instance" }),
		/administrators/,
	);
	const instanceDash = await service.createDashboard(db, admin, { name: "Instance", scope: "instance", withSuggestedWidgets: true });
	assert.ok(instanceDash.widgetCount >= 5);

	const dash = await service.createDashboard(db, owner, { name: "Mine", scope: "personal" });
	const tasksWidget = await service.addWidget(db, owner, dash.id, {
		kind: "tasks", config: { scope: "personal", chart: "bar", days: 30 },
	});
	await service.addWidget(db, owner, dash.id, { kind: "drive", config: { scope: "team", chart: "stat", days: 30 } });
	await service.addWidget(db, owner, dash.id, { kind: "forms", config: { scope: "personal", chart: "bar", days: 30 } });
	await service.addWidget(db, owner, dash.id, { kind: "ai_usage", config: { scope: "personal", chart: "line", days: 30 } });
	await service.addWidget(db, owner, dash.id, { kind: "tables", config: { scope: "personal", chart: "bar", days: 30 } });
	await service.addWidget(db, owner, dash.id, { kind: "calendar", config: { scope: "personal", chart: "line", days: 14 } });

	// Non-admin cannot add an instance widget even to their own dashboard.
	await assert.rejects(
		() => service.addWidget(db, owner, dash.id, { kind: "instance" }),
		/administrators/,
	);
	await assert.rejects(
		() => service.addWidget(db, owner, dash.id, { kind: "tasks", config: { scope: "instance" } }),
		/administrators/,
	);

	let detail = await service.getDashboardDetail(db, owner, dash.id);
	const byKind = Object.fromEntries(detail.widgets.map((w, i) => [w.kind, detail.data[i]]));
	assert.equal(byKind.tasks.stats.find((s) => s.key === "open").value, 1);
	assert.equal(byKind.tasks.stats.find((s) => s.key === "overdue").value, 1);
	assert.equal(byKind.tasks.stats.find((s) => s.key === "completed_in_period").value, 1);
	assert.equal(byKind.drive.stats.find((s) => s.key === "storage_bytes").value, 1000);
	assert.equal(byKind.drive.stats.find((s) => s.key === "shared_items").value, 1, "trashed shared item excluded");
	assert.equal(byKind.drive.stats.find((s) => s.key === "trashed").value, 1);
	assert.equal(byKind.forms.stats.find((s) => s.key === "responses_in_period").value, 2, "trashed form responses excluded");
	assert.equal(byKind.forms.stats.find((s) => s.key === "forms").value, 1, "trashed form excluded");
	assert.equal(byKind.ai_usage.stats.find((s) => s.key === "cost_usd_micros").value, 1234);
	assert.equal(byKind.tables.stats.find((s) => s.key === "records_total").value, 1);
	assert.equal(byKind.calendar.stats.find((s) => s.key === "upcoming").value, 1, "declined/cancelled events excluded");

	// Stranger: 404 like a missing dashboard. Viewer: read-only, and the
	// personal tasks widget shows the viewer's own numbers, not the owner's.
	await assert.rejects(() => service.getDashboardDetail(db, stranger, dash.id), /not found/);
	await service.shareDashboard(db, owner, dash.id, { email: "viewer@example.com", role: "viewer" });
	detail = await service.getDashboardDetail(db, viewer, dash.id);
	const viewerTasks = detail.data[detail.widgets.findIndex((w) => w.kind === "tasks")];
	assert.equal(viewerTasks.stats.find((s) => s.key === "open").value, 1);
	assert.equal(viewerTasks.stats.find((s) => s.key === "overdue").value, 0);
	// Team drive widget now aggregates owner + viewer.
	const teamDrive = detail.data[detail.widgets.findIndex((w) => w.kind === "drive")];
	assert.equal(teamDrive.stats.find((s) => s.key === "storage_bytes").value, 1500);
	await assert.rejects(
		() => service.addWidget(db, viewer, dash.id, { kind: "tasks" }),
		/permission/,
	);
	await assert.rejects(
		() => service.shareDashboard(db, viewer, dash.id, { email: "stranger@example.com", role: "viewer" }),
		/permission/,
	);
	await assert.rejects(() => service.deleteDashboard(db, viewer, dash.id), /permission/);

	// Sharing the instance dashboard with a non-admin never leaks instance data.
	await service.shareDashboard(db, admin, instanceDash.id, { email: "viewer@example.com", role: "viewer" });
	const sharedInstance = await service.getDashboardDetail(db, viewer, instanceDash.id);
	assert.ok(sharedInstance.data.every((entry) => entry.unavailable === "admin_only"));
	const adminInstance = await service.getDashboardDetail(db, admin, instanceDash.id);
	const instanceWidget = adminInstance.data[adminInstance.widgets.findIndex((w) => w.kind === "instance")];
	assert.equal(instanceWidget.stats.find((s) => s.key === "users_total").value, 4);
	assert.equal(instanceWidget.stats.find((s) => s.key === "users_admins").value, 1);

	// Pinned form the viewer does not own is forbidden, not leaked.
	const pinned = await service.addWidget(db, owner, dash.id, {
		kind: "forms", config: { scope: "personal", chart: "bar", days: 30, sourceId: "f1" },
	});
	detail = await service.getDashboardDetail(db, viewer, dash.id);
	assert.equal(detail.data[detail.widgets.findIndex((w) => w.id === pinned.id)].unavailable, "source_forbidden");
	await service.deleteWidget(db, owner, dash.id, pinned.id);

	// Widget edit + reorder validation.
	const edited = await service.updateWidget(db, owner, dash.id, tasksWidget.id, {
		config: { scope: "personal", chart: "pie", days: 7 },
	});
	assert.equal(edited.config.chart, "pie");
	await assert.rejects(
		() => service.updateWidget(db, owner, dash.id, tasksWidget.id, { config: { scope: "instance" } }),
		/administrators/,
	);
});

test("service: report setting is opt-in per user and clears on unshare", async () => {
	const db = makeDb();
	const dash = await service.createDashboard(db, owner, { name: "Reports" });
	await service.shareDashboard(db, owner, dash.id, { email: "viewer@example.com", role: "viewer" });

	// Default: no setting, disabled, nothing scheduled — no mail ever.
	let setting = await service.getReportSetting(db, viewer, dash.id);
	assert.equal(setting.enabled, false);
	assert.equal(setting.nextRunAt, null);

	setting = await service.setReportSetting(db, viewer, dash.id, {
		enabled: true, frequency: "weekly", hourUtc: 7, day: 1,
	});
	assert.equal(setting.enabled, true);
	assert.ok(setting.nextRunAt > Date.now());
	// The owner's setting is independent.
	assert.equal((await service.getReportSetting(db, owner, dash.id)).enabled, false);

	// Turning off clears the slot so the sweep cannot pick it up.
	setting = await service.setReportSetting(db, viewer, dash.id, {
		enabled: false, frequency: "weekly", hourUtc: 7, day: 1,
	});
	assert.equal(setting.nextRunAt, null);

	// Re-enable, then unshare: the setting is deleted with the access.
	await service.setReportSetting(db, viewer, dash.id, { enabled: true, frequency: "daily", hourUtc: 7, day: 1 });
	await service.unshareDashboard(db, owner, dash.id, viewer.id);
	await assert.rejects(() => service.getReportSetting(db, viewer, dash.id), /not found/);
});

test("guardrails: module registration, gates, migrations, backups, help", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	const modules = read("src/lib/workspace/modules.ts");
	const entry = modules.split("\n").find((line) => line.includes('id: "dashboards"'));
	assert.ok(entry, "dashboards module entry exists");
	assert.match(entry, /defaultEnabled: false/);
	assert.match(entry, /appId: "app-dashboards"/);
	assert.doesNotMatch(entry, /unavailable/);

	// Launcher / apps menu / Ctrl+K / rail all read the same visible-apps list.
	for (const path of ["src/lib/apps/availability-utils.ts", "src/components/apps-menu.tsx"]) {
		assert.match(read(path), /app-dashboards/, path);
	}
	assert.match(read("src/components/route-title-utils.ts"), /\/dashboards/);
	assert.match(read("src/components/agent/floating-assistant.tsx"), /\/dashboards/);
	assert.ok(existsSync(join(root, "public/icons/apps/dashboards.svg")));

	// API gate is fail-closed on the module; scheduler runs the report sweep.
	assert.match(read("src/lib/dashboards/http.ts"), /isWorkspaceModuleEnabled\(env\.DB, "dashboards"\)/);
	assert.match(read("src/lib/scheduled/jobs.ts"), /runDashboardReports/);
	// Reports only ever read enabled settings with a due slot.
	assert.match(read("src/lib/dashboards/reports.ts"), /enabled = 1 AND next_run_at IS NOT NULL/);
	assert.match(read("src/lib/tools/registry.ts"), /dashboardsTools/);

	for (const path of [
		"drizzle/migrations/0144_ep_dashboards.sql",
		"drizzle/migrations-pg/0068_ep_dashboards.sql",
		"drizzle/migrations-mysql/0068_ep_dashboards.sql",
	]) {
		const sql = read(path);
		for (const table of ["ep_dashboards", "ep_dashboard_widgets", "ep_dashboard_members", "ep_dashboard_reports"]) {
			assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`), `${path} ${table}`);
		}
	}
	for (const path of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		assert.match(read(path), /ep_dashboard_reports/, path);
	}
	assert.match(read("src/lib/help/articles.ts"), /opendashboards-reports-and-scopes/);
	assert.match(read("src/lib/i18n/en.json"), /"apps\.dashboards"/);
	assert.match(read("public/locales/cs.json"), /"apps\.dashboards"/);
});

test("service: accounting widget is permission-aware per viewer", async () => {
	const db = makeDb();
	// Rebuild the fixture tables the accounting provider reads.
	const now = Date.now();
	const today = new Date(now).toISOString().slice(0, 10);
	const past = new Date(now - 10 * 86_400_000).toISOString().slice(0, 10);
	// makeDb hides sqlite; reach the tables through the service DB handle.
	const exec = async (sql, ...binds) => db.prepare(sql).bind(...binds).run();
	await exec("INSERT INTO ep_workspace_modules VALUES ('accounting', 1, ?)", now);
	await exec(`CREATE TABLE ep_accounting_invoices (
		id TEXT PRIMARY KEY, direction TEXT, status TEXT, issue_date TEXT, due_date TEXT,
		currency TEXT, total_minor INTEGER, paid_minor INTEGER)`);
	await exec(`CREATE TABLE ep_accounting_transactions (
		id TEXT PRIMARY KEY, kind TEXT, date TEXT, amount_minor INTEGER)`);
	await exec("CREATE TABLE ep_accounting_access (user_id TEXT PRIMARY KEY, granted_by TEXT, created_at INTEGER)");
	await exec("INSERT INTO ep_accounting_invoices VALUES ('i1','issued','issued',?,?, 'CZK', 100000, 0)", past, past);
	await exec("INSERT INTO ep_accounting_invoices VALUES ('i2','issued','issued',?,?, 'CZK', 50000, 50000)", today, today);
	await exec("INSERT INTO ep_accounting_invoices VALUES ('i3','received','paid',?,?, 'EUR', 20000, 20000)", today, today);
	await exec("INSERT INTO ep_accounting_transactions VALUES ('x1','income',?, 123400)", today);
	await exec("INSERT INTO ep_accounting_transactions VALUES ('x2','expense',?, 23400)", today);

	const dash = await service.createDashboard(db, admin, { name: "Money", scope: "personal" });
	const widget = await service.addWidget(db, admin, dash.id, {
		kind: "accounting", config: { scope: "personal", chart: "bar", days: 30 },
	});
	let detail = await service.getDashboardDetail(db, admin, dash.id);
	let data = detail.data[detail.widgets.findIndex((w) => w.id === widget.id)];
	assert.equal(data.unavailable, null);
	assert.equal(data.stats.find((s) => s.key === "accounting_unpaid").value, 1);
	assert.equal(data.stats.find((s) => s.key === "accounting_overdue").value, 1);
	assert.equal(data.stats.find((s) => s.key === "accounting_income_in_period").value, 1234);
	assert.deepEqual(data.rows, [{ label: "unpaid CZK", value: "1000.00" }]);

	// Sharing the dashboard does not share accounting access.
	await service.shareDashboard(db, admin, dash.id, { email: "viewer@example.com", role: "viewer" });
	detail = await service.getDashboardDetail(db, viewer, dash.id);
	data = detail.data[detail.widgets.findIndex((w) => w.id === widget.id)];
	assert.equal(data.unavailable, "source_forbidden");
	// A selected-user grant (ep_accounting_access) unlocks it for that viewer.
	await exec("INSERT INTO ep_accounting_access VALUES ('u2', 'admin', ?)", now);
	detail = await service.getDashboardDetail(db, viewer, dash.id);
	data = detail.data[detail.widgets.findIndex((w) => w.id === widget.id)];
	assert.equal(data.unavailable, null);
});

test("patch46 wiring: provider registry covers every kind, no custom Dropdown", () => {
	const registry = readFileSync(join(root, "src/lib/dashboards/widget-providers.ts"), "utf8");
	for (const kind of core.WIDGET_KINDS) {
		assert.match(registry, new RegExp(`${kind}: \\{ kind: "${kind}"`), `provider for ${kind}`);
	}
	assert.ok(core.WIDGET_KINDS.includes("accounting"));
	const ui = readFileSync(join(root, "src/app/dashboards/ui.tsx"), "utf8");
	assert.doesNotMatch(ui, /function Dropdown/);
	for (const page of ["src/app/dashboards/page.tsx", "src/app/dashboards/[dashboardId]/page.tsx"]) {
		const source = readFileSync(join(root, page), "utf8");
		assert.doesNotMatch(source, /<Dropdown/);
		assert.match(source, /from "@\/design-system"/);
		assert.match(source, /<Select/);
	}
});
