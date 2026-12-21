import type { CatalogPlugin } from "@/lib/plugins/list-types";
import type { PluginState } from "@/lib/plugins/types";
import { resolveWorkspaceAppIcon, WORKSPACE_APP_ICONS } from "./workspace-icons";

type Catalog = Pick<CatalogPlugin, "id" | "kind" | "requires" | "app">[];

/**
 * Whether an app can be used at all on this installation: it is in the build, an admin has not switched it off, and every app it requires is available too.
 */
export function isAppOn(catalog: Catalog, built: ReadonlySet<string>, states: ReadonlyMap<string, Pick<PluginState, "enabled">>, id: string, seen: string[] = []): boolean {
	const entry = catalog.find((candidate) => candidate.id === id);
	if (!entry || entry.kind !== "app" || !built.has(id) || seen.includes(id)) return false;
	if (!(states.get(id)?.enabled ?? true)) return false;
	return entry.requires.every((needed) => isAppOn(catalog, built, states, needed, [...seen, id]));
}

export type MenuApp = { id: string; href: string; labelKey: string; icon: string; menu: boolean; order: number };

/** The apps this account sees: available ones its account switches allow, in menu order. */
export function visibleApps(catalog: Catalog, built: ReadonlySet<string>, states: ReadonlyMap<string, Pick<PluginState, "enabled">>, account: Partial<Record<"calendarEnabled" | "driveEnabled", boolean | null | undefined>> & { role?: string | null; accountingAccess?: boolean; crmAccess?: boolean }): MenuApp[] {
	const apps: MenuApp[] = catalog
		.flatMap((entry) => (entry.app && isAppOn(catalog, built, states, entry.id) && (!entry.app.account || account[entry.app.account] !== false) ? [{ id: entry.id, href: entry.app.href, labelKey: entry.app.labelKey, icon: resolveWorkspaceAppIcon(entry.app.icon ?? entry.id), menu: !!entry.app.menu, order: entry.app.order }] : []));
	if (isAppOn(catalog, built, states, "app-drive") && account.driveEnabled !== false) {
		apps.push(
			{ id: "app-docs", href: "/docs", labelKey: "apps.docs", icon: WORKSPACE_APP_ICONS.docs, menu: true, order: 42 },
			{ id: "app-sheets", href: "/sheets", labelKey: "apps.sheets", icon: WORKSPACE_APP_ICONS.sheets, menu: true, order: 44 },
			{ id: "app-slides", href: "/slides", labelKey: "apps.slides", icon: WORKSPACE_APP_ICONS.slides, menu: true, order: 46 },
		);
	}
	apps.push(
		// The unified overview is not a module: it aggregates whichever modules are on.
		{ id: "app-overview", href: "/overview", labelKey: "apps.overview", icon: WORKSPACE_APP_ICONS.overview, menu: true, order: 5 },
		{ id: "app-meet", href: "/meet", labelKey: "apps.meet", icon: WORKSPACE_APP_ICONS.meet, menu: true, order: 52 },
		{ id: "app-chat", href: "/chat", labelKey: "apps.chat", icon: WORKSPACE_APP_ICONS.chat, menu: true, order: 54 },
		{ id: "app-forms", href: "/forms", labelKey: "apps.forms", icon: WORKSPACE_APP_ICONS.forms, menu: true, order: 56 },
		{ id: "app-sites", href: "/sites", labelKey: "apps.sites", icon: WORKSPACE_APP_ICONS.sites, menu: true, order: 58 },
		{ id: "app-keep", href: "/keep", labelKey: "apps.keep", icon: WORKSPACE_APP_ICONS.keep, menu: true, order: 60 },
		{ id: "app-tasks", href: "/tasks", labelKey: "apps.tasks", icon: WORKSPACE_APP_ICONS.tasks, menu: true, order: 62 },
		{ id: "app-mind", href: "/mind", labelKey: "apps.mind", icon: WORKSPACE_APP_ICONS.mind, menu: true, order: 63 },
		{ id: "app-automate", href: "/automate", labelKey: "apps.automate", icon: WORKSPACE_APP_ICONS.automate, menu: true, order: 64 },
		{ id: "app-tables", href: "/tables", labelKey: "apps.tables", icon: WORKSPACE_APP_ICONS.tables, menu: true, order: 65 },
		{ id: "app-dashboards", href: "/dashboards", labelKey: "apps.dashboards", icon: WORKSPACE_APP_ICONS.dashboards, menu: true, order: 66 },
		{ id: "app-warehouse", href: "/warehouse", labelKey: "apps.warehouse", icon: WORKSPACE_APP_ICONS.warehouse, menu: true, order: 68 },
		{ id: "app-market", href: "/market", labelKey: "apps.market", icon: WORKSPACE_APP_ICONS.market, menu: true, order: 69 },
		{ id: "app-pdfcraft", href: "/craft/pdfcraft", labelKey: "apps.pdfcraft", icon: WORKSPACE_APP_ICONS.pdfcraft, menu: true, order: 70 },
		{ id: "app-figcraft", href: "/craft/figcraft", labelKey: "apps.figcraft", icon: WORKSPACE_APP_ICONS.figcraft, menu: true, order: 72 },
		{ id: "app-photocraft", href: "/craft/photocraft", labelKey: "apps.photocraft", icon: WORKSPACE_APP_ICONS.photocraft, menu: true, order: 74 },
		{ id: "app-vectorcraft", href: "/craft/vectorcraft", icon: WORKSPACE_APP_ICONS.vectorcraft, labelKey: "apps.vectorcraft", menu: true, order: 76 },
		{ id: "app-designcraft", href: "/craft/designcraft", labelKey: "apps.designcraft", icon: WORKSPACE_APP_ICONS.designcraft, menu: true, order: 78 },
	);
	// OpenAccounting is for admins plus the users an admin selected in its
	// plugin settings (David, 2026-12-21): like Admin it rides on the
	// account, so the launcher, apps menu, Ctrl+K and right rail — all fed
	// by this list — never offer it to anyone else. getVisibleApps still
	// applies the module toggle on top.
	if (account.role === "admin" || account.accountingAccess) {
		apps.push({ id: "app-accounting", href: "/accounting", labelKey: "apps.accounting", icon: WORKSPACE_APP_ICONS.accounting, menu: true, order: 67 });
	}
	// Admin is not a module either, but only an admin account may open it, so it
	// rides on the account role: the launcher, apps menu and Ctrl+K all read
	// this list, and none of them may offer /admin to a plain user. OpenCRM is
	// the same shape (a module, but administrators only): its tile rides on
	// the role here and getVisibleApps still filters it by the module toggle,
	// so a plain user never sees it and an admin sees it only while it is on.
	if (account.role === "admin" || account.crmAccess) {
		apps.push({ id: "app-crm", href: "/crm", labelKey: "apps.crm", icon: WORKSPACE_APP_ICONS.crm, menu: true, order: 66.5 });
	}
	if (account.role === "admin") {
		apps.push({ id: "app-admin", href: "/admin", labelKey: "apps.admin", icon: WORKSPACE_APP_ICONS.admin, menu: true, order: 90 });
	}
	return apps.sort((a, b) => a.order - b.order);
}
