/*
 * Modular plugin-slot registry for the right quick companion rail.
 * Replaces the hardcoded 7-item union so modules and platform utilities
 * can register mini-views cleanly, automatically gated by visible apps
 * (which already enforce the central module access matrix).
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

export type RailPluginEntry = {
	id: RailPluginId;
	/** Required visible app id; null for always-available platform panels (notifications, quick-actions). */
	appId: string | null;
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
		appId: null,
		labelEn: "Quick Actions",
		labelCs: "Rychlé akce",
		icon: WORKSPACE_APP_ICONS.overview,
		href: "/overview",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: [],
	},
	{
		id: "notifications",
		appId: null,
		labelEn: "Notifications",
		labelCs: "Notifikace",
		icon: WORKSPACE_APP_ICONS.overview,
		href: "/overview",
		activeRing: "bg-amber-100 ring-2 ring-amber-500/40",
		prefixes: [],
	},
	{
		id: "calendar",
		appId: "app-calendar",
		labelEn: "OpenCal",
		labelCs: "OpenCal",
		icon: WORKSPACE_APP_ICONS.calendar,
		href: "/calendar",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/calendar", "/booking"],
	},
	{
		id: "keep",
		appId: "app-keep",
		labelEn: "OpenKeep",
		labelCs: "OpenKeep",
		icon: WORKSPACE_APP_ICONS.keep,
		href: "/keep",
		activeRing: "bg-amber-100 ring-2 ring-amber-500/40",
		prefixes: ["/keep"],
	},
	{
		id: "tasks",
		appId: "app-tasks",
		labelEn: "OpenTasks",
		labelCs: "OpenTasks",
		icon: WORKSPACE_APP_ICONS.tasks,
		href: "/tasks",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/tasks"],
	},
	{
		id: "contacts",
		appId: "app-contacts",
		labelEn: "OpenContacts",
		labelCs: "OpenContacts",
		icon: WORKSPACE_APP_ICONS.contacts,
		href: "/contacts",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/contacts"],
	},
	{
		id: "drive",
		appId: "app-drive",
		labelEn: "OpenDrive",
		labelCs: "OpenDrive",
		icon: WORKSPACE_APP_ICONS.drive,
		href: "/drive",
		activeRing: "bg-emerald-100 ring-2 ring-emerald-500/40",
		prefixes: ["/drive", "/shared-drives"],
	},
	{
		id: "chat",
		appId: "app-chat",
		labelEn: "OpenChat",
		labelCs: "OpenChat",
		icon: WORKSPACE_APP_ICONS.chat,
		href: "/chat",
		activeRing: "bg-emerald-100 ring-2 ring-emerald-500/40",
		prefixes: ["/chat"],
	},
	{
		id: "mail",
		appId: "app-email",
		labelEn: "OpenMail",
		labelCs: "OpenMail",
		icon: WORKSPACE_APP_ICONS.mail,
		href: "/inbox",
		activeRing: "bg-blue-100 ring-2 ring-blue-500/40",
		prefixes: ["/inbox", "/compose", "/sent", "/drafts", "/starred", "/snoozed", "/spam", "/trash", "/archived", "/labels/", "/folders/"],
	},
	{
		id: "crm",
		appId: "app-crm",
		labelEn: "OpenCRM",
		labelCs: "OpenCRM",
		icon: WORKSPACE_APP_ICONS.crm,
		href: "/crm",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: ["/crm"],
	},
	{
		id: "warehouse",
		appId: "app-warehouse",
		labelEn: "OpenWarehouse",
		labelCs: "OpenWarehouse",
		icon: WORKSPACE_APP_ICONS.warehouse,
		href: "/warehouse",
		activeRing: "bg-teal-100 ring-2 ring-teal-500/40",
		prefixes: ["/warehouse"],
	},
	{
		id: "dashboards",
		appId: "app-dashboards",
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
