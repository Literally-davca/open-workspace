import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");

/*
 * Phase-5 right quick rail (patch46 segment E): the plugin-slot registry
 * gates every panel — including the cross-module Notifications Center and
 * Quick Actions — on the visible-app set (the central access matrix), the
 * five mini-views actually search/act instead of linking out, pinned
 * dashboard KPIs persist in the synced side-panel prefs, and the desktop
 * rail scrolls instead of overflowing with 12 icons.
 */

const dir = mkdtempSync(join(tmpdir(), "ow-rail-phase5-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: { registry: join(root, "src/components/workspace/rail-registry.ts") },
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const registry = await import(pathToFileURL(join(dir, "registry.mjs")).href);
const { RAIL_PLUGINS, RAIL_PLUGIN_MAP, railPluginVisible, visibleRailPluginIds } = registry;
const ALL_IDS = RAIL_PLUGINS.map((p) => p.id);

test("registry holds the 12 rail panels, each gated on at least one app", () => {
	assert.equal(RAIL_PLUGINS.length, 12);
	for (const id of ["quick-actions", "notifications", "crm", "warehouse", "dashboards"]) {
		assert.ok(RAIL_PLUGIN_MAP[id], `${id} registered`);
	}
	for (const entry of RAIL_PLUGINS) {
		assert.ok(Array.isArray(entry.appIds) && entry.appIds.length > 0, `${entry.id} names its gating apps`);
		assert.ok(entry.labelEn && entry.labelCs, `${entry.id} has EN+CS labels`);
	}
	// Notifications and Quick Actions used to be always-visible (appId: null)
	// with the same overview icon; both are fixed.
	assert.notEqual(RAIL_PLUGIN_MAP.notifications.icon, RAIL_PLUGIN_MAP["quick-actions"].icon);
	assert.ok(!RAIL_PLUGIN_MAP.notifications.icon.includes("overview"));
});

test("notifications / quick actions hide when the account can open none of their sources", () => {
	const none = new Set();
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.notifications, none), false);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP["quick-actions"], none), false);
	// Unknown visible-apps answer: show nothing, never flash gated panels.
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.notifications, null), false);
	assert.deepEqual(visibleRailPluginIds(ALL_IDS, null), []);

	// One accessible source is enough, and only that panel unlocks.
	const tasksOnly = new Set(["app-tasks"]);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.notifications, tasksOnly), true);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP["quick-actions"], tasksOnly), true);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.crm, tasksOnly), false);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.warehouse, tasksOnly), false);

	// Dashboards alone unlocks neither cross-module panel (it is only a
	// quick-action link target, not a create target or a notice source).
	const dashboardsOnly = new Set(["app-dashboards"]);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.notifications, dashboardsOnly), false);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP["quick-actions"], dashboardsOnly), false);
	assert.deepEqual(visibleRailPluginIds(ALL_IDS, dashboardsOnly), ["dashboards"]);

	// Accounting feeds notifications but is not a quick-action target.
	const accountingOnly = new Set(["app-accounting"]);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP.notifications, accountingOnly), true);
	assert.equal(railPluginVisible(RAIL_PLUGIN_MAP["quick-actions"], accountingOnly), false);
});

test("visibleRailPluginIds keeps user order and drops hidden panels", () => {
	const enabled = new Set(["app-crm", "app-warehouse", "app-tasks", "app-keep"]);
	assert.deepEqual(visibleRailPluginIds(["warehouse", "crm", "mail", "tasks"], enabled), ["warehouse", "crm", "tasks"]);
	assert.deepEqual(visibleRailPluginIds(ALL_IDS, enabled, ["crm", "notifications"]), [
		"quick-actions",
		"keep",
		"tasks",
		"warehouse",
	]);
});

test("mini-views search and act inline instead of only linking out", () => {
	const views = read("src/components/workspace/side-panel-phase5-views.tsx");
	// CRM: cross-entity search (companies/contacts) + activity creation.
	assert.ok(views.includes("/api/crm/search"), "CRM searches companies/contacts/deals/tickets");
	assert.ok(views.includes('"/api/crm/activities"'), "CRM can add an activity inline");
	assert.ok(views.includes("flattenCrmSearch"), "search results cover all four entity types");
	// Warehouse: exact-code lookup, camera scan, quick receipt/issue.
	assert.ok(views.includes("/api/warehouse/lookup"), "warehouse exact SKU/EAN lookup");
	assert.ok(views.includes("BarcodeDetector"), "warehouse camera scanner");
	assert.ok(views.includes("getUserMedia"), "scanner uses the camera");
	assert.ok(views.includes('"/api/warehouse/movements"'), "quick receipt/issue posts a movement");
	assert.ok(views.includes('"receipt"') && views.includes('"issue"'), "both movement kinds offered");
	// Dashboards: pinned KPI stats from widget data.
	assert.ok(views.includes("pinnedKpiWidgetIds"), "dashboards render pinned KPIs");
	assert.ok(views.includes("/api/dashboards/"), "pinned KPI data comes from dashboard detail");
	// Notifications: approvals decidable inline + more than the old two sources.
	assert.ok(views.includes("/api/workspace/automate/approvals"), "automate approvals listed");
	assert.ok(views.includes('decision'), "approvals can be approved/rejected inline");
	for (const source of ["/api/warehouse/alerts", "/api/crm/overview", "/api/accounting/overview", "/api/workspace/tasks", "/api/workspace/mini-calendar"]) {
		assert.ok(views.includes(source), `notifications aggregate ${source}`);
	}
	// Quick Actions: all four create forms inline, each gated per app.
	assert.ok(views.includes("CrmActivityQuickForm"), "quick CRM activity form");
	assert.ok(views.includes("WarehouseQuickMove"), "quick warehouse movement form");
	for (const appId of ["app-tasks", "app-keep", "app-crm", "app-warehouse"]) {
		assert.ok(views.includes(`enabledAppIds.has("${appId}")`), `quick actions gate ${appId} separately`);
	}
	// Cross-module views must not fetch sources the account cannot open.
	assert.ok(views.includes('enabled.has("app-automate")'), "notifications fetch only accessible sources");
});

test("desktop rail scrolls its icon column and the customize popover is capped", () => {
	const panel = read("src/components/workspace/workspace-side-panel.tsx");
	assert.ok(panel.includes("min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto"), "icon column scrolls within the rail");
	assert.ok(panel.includes("[scrollbar-width:none]"), "scrollbar hidden like the mobile pill");
	assert.ok(panel.includes("max-h-[calc(100dvh-8rem)]"), "customize popover cannot overflow the viewport");
	// Gating goes through the registry helper, and a revoked panel closes.
	assert.ok(panel.includes("visibleRailPluginIds(prefs.order, enabledIds"), "rail gating via registry");
	assert.ok(!panel.includes("reqApp === null"), "no always-visible rail panel remains");
	assert.ok(panel.includes("adminEnabledRailApps.includes(tab as RailAppId)"), "open drawer closes when access is revoked");
	// Pinned KPIs ride the synced side-panel prefs.
	assert.ok(panel.includes("pinnedKpiWidgetIds"), "pinned KPIs in rail prefs");
});

test("side-panel prefs API accepts and bounds pinned KPI ids", () => {
	const route = read("src/app/api/profile/side-panel/route.ts");
	assert.ok(route.includes("pinnedKpiWidgetIds"), "schema carries pinned KPIs");
	assert.ok(route.includes(".max(12)"), "pinned KPI list is bounded");
	assert.ok(route.includes("default([])"), "old stored configs without pins still parse");
});
