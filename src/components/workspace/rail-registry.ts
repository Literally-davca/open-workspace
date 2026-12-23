/*
 * Modular plugin-slot registry for the right quick companion rail.
 * Replaces the hardcoded 7-item union so modules and platform utilities
 * can register mini-views cleanly, automatically gated by visible apps
 * (which already enforce the central module access matrix).
 *
 * Every entry names the visible-app ids that unlock it (`appIds`, any-of):
 * a module mini-view needs its own app, while the cross-module platform
 * panels (Notifications, Quick Actions) need at least one of the apps they
 * aggregate / act on — a user with access to none of those sources must not
 * see an empty panel (or learn that the sources exist). There is deliberately
 * no "always visible" entry any more.
 */

import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

export type RailPluginId =
	| "quick-actions"
	| "notifications"
	| "calendar"
	| "keep"
	| "tasks"
	| "contacts"
	| "drive"
	| "chat"
	| "mail"
	| "crm"
	| "warehouse"
	| "dashboards";

/** Apps the Notifications Center aggregates; it shows only if one is accessible. */
export const NOTIFICATION_SOURCE_APP_IDS = [
	"app-automate",
	"app-warehouse",
	"app-crm",
	"app-accounting",
	"app-tasks",
	"app-calendar",
] as const;

/** Apps Quick Actions can create into; it shows only if one is accessible. */
export const QUICK_ACTION_APP_IDS = ["app-tasks", "app-keep", "app-crm", "app-warehouse"] as const;

export type RailPluginEntry = {
	id: RailPluginId;
	/** Visible-app ids that unlock this panel; any one of them is enough. */
	appIds: readonly string[];
	labelEn: string;
	labelCs: string;
	icon: string;
	href: string;
	activeRing: string;
	prefixes: string[];
};

export const RAIL_PLUGINS: readonly RailPluginEntry[] = [
	{
		id: "quick-actions",
		appIds: QUICK_ACTION_APP_IDS,
		labelEn: "Quick Actions",
		labelCs: "Rychlé akce",
		icon: "/icons/apps/quick-actions.svg",
		href: "/overview",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: [],
	},
	{
		id: "notifications",
		appIds: NOTIFICATION_SOURCE_APP_IDS,
		labelEn: "Notifications",
		labelCs: "Notifikace",
		icon: "/icons/apps/notifications.svg",
		href: "/overview",
		activeRing: "bg-amber-100 ring-2 ring-amber-500/40",
		prefixes: [],
	},
	{
		id: "calendar",
		appIds: ["app-calendar"],
		labelEn: "OpenCal",
		labelCs: "OpenCal",
		icon: WORKSPACE_APP_ICONS.calendar,
		href: "/calendar",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/calendar", "/booking"],
	},
	{
		id: "keep",
		appIds: ["app-keep"],
		labelEn: "OpenKeep",
		labelCs: "OpenKeep",
		icon: WORKSPACE_APP_ICONS.keep,
		href: "/keep",
		activeRing: "bg-amber-100 ring-2 ring-amber-500/40",
		prefixes: ["/keep"],
	},
	{
		id: "tasks",
		appIds: ["app-tasks"],
		labelEn: "OpenTasks",
		labelCs: "OpenTasks",
		icon: WORKSPACE_APP_ICONS.tasks,
		href: "/tasks",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/tasks"],
	},
	{
		id: "contacts",
		appIds: ["app-contacts"],
		labelEn: "OpenContacts",
		labelCs: "OpenContacts",
		icon: WORKSPACE_APP_ICONS.contacts,
		href: "/contacts",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/contacts"],
	},
	{
		id: "drive",
		appIds: ["app-drive"],
		labelEn: "OpenDrive",
		labelCs: "OpenDrive",
		icon: WORKSPACE_APP_ICONS.drive,
		href: "/drive",
		activeRing: "bg-emerald-100 ring-2 ring-emerald-500/40",
		prefixes: ["/drive", "/shared-drives"],
	},
	{
		id: "chat",
		appIds: ["app-chat"],
		labelEn: "OpenChat",
		labelCs: "OpenChat",
		icon: WORKSPACE_APP_ICONS.chat,
		href: "/chat",
		activeRing: "bg-emerald-100 ring-2 ring-emerald-500/40",
		prefixes: ["/chat"],
	},
	{
		id: "mail",
		appIds: ["app-email"],
		labelEn: "OpenMail",
		labelCs: "OpenMail",
		icon: WORKSPACE_APP_ICONS.mail,
		href: "/inbox",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/inbox", "/compose", "/sent", "/drafts", "/starred", "/snoozed", "/spam", "/trash", "/archived", "/labels/", "/folders/"],
	},
	{
		id: "crm",
		appIds: ["app-crm"],
		labelEn: "OpenCRM",
		labelCs: "OpenCRM",
		icon: WORKSPACE_APP_ICONS.crm,
		href: "/crm",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: ["/crm"],
	},
	{
		id: "warehouse",
		appIds: ["app-warehouse"],
		labelEn: "OpenWarehouse",
		labelCs: "OpenWarehouse",
		icon: WORKSPACE_APP_ICONS.warehouse,
		href: "/warehouse",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: ["/warehouse"],
	},
	{
		id: "dashboards",
		appIds: ["app-dashboards"],
		labelEn: "OpenDashboards",
		labelCs: "OpenDashboards",
		icon: WORKSPACE_APP_ICONS.dashboards,
		href: "/dashboards",
		activeRing: "bg-indigo-100 ring-2 ring-indigo-500/40",
		prefixes: ["/dashboards"],
	},
];

export const RAIL_PLUGIN_MAP: Record<RailPluginId, RailPluginEntry> = Object.fromEntries(
	RAIL_PLUGINS.map((p) => [p.id, p]),
) as Record<RailPluginId, RailPluginEntry>;

/**
 * Whether a panel may show for the apps this account can open. `null` means
 * the visible-apps answer is not known yet — show nothing rather than flash
 * panels the account may have no access to.
 */
export function railPluginVisible(
	entry: RailPluginEntry,
	enabledAppIds: ReadonlySet<string> | null,
): boolean {
	if (!enabledAppIds) return false;
	return entry.appIds.some((appId) => enabledAppIds.has(appId));
}

/** The rail panels to render, in the user's order, minus access-denied and user-hidden ones. */
export function visibleRailPluginIds(
	order: readonly RailPluginId[],
	enabledAppIds: ReadonlySet<string> | null,
	hiddenIds: readonly RailPluginId[] = [],
): RailPluginId[] {
	const hidden = new Set(hiddenIds);
	return order.filter((id) => {
		const entry = RAIL_PLUGIN_MAP[id];
		return entry !== undefined && !hidden.has(id) && railPluginVisible(entry, enabledAppIds);
	});
}
