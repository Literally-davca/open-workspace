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
export function visibleApps(catalog: Catalog, built: ReadonlySet<string>, states: ReadonlyMap<string, Pick<PluginState, "enabled">>, account: Partial<Record<"calendarEnabled" | "driveEnabled", boolean | null | undefined>>): MenuApp[] {
	const apps: MenuApp[] = catalog
		.flatMap((entry) => (entry.app && isAppOn(catalog, built, states, entry.id) && (!entry.app.account || account[entry.app.account] !== false) ? [{ id: entry.id, href: entry.app.href, labelKey: entry.app.labelKey, icon: resolveWorkspaceAppIcon(entry.app.icon ?? entry.id), menu: !!entry.app.menu, order: entry.app.order }] : []));
	if (isAppOn(catalog, built, states, "app-drive") && account.driveEnabled !== false) {
		apps.push(
			{ id: "app-shared-drives", href: "/shared-drives", labelKey: "apps.sharedDrives", icon: WORKSPACE_APP_ICONS.sharedDrives, menu: true, order: 45 },
			{ id: "app-editor", href: "/editor", labelKey: "apps.editor", icon: WORKSPACE_APP_ICONS.docs, menu: true, order: 46 },
		);
	}
	return apps.sort((a, b) => a.order - b.order);
}
