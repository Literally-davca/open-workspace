import { getPluginStates } from "@/lib/plugins/state";
import { buildPlugins } from "@/lib/plugins/host";
import { catalog } from "@/lib/plugins/sync";
import { APP_ID_TO_MODULE_ID, getEnabledModulesMap } from "@/lib/workspace/modules";
import { isAppOn, visibleApps, type MenuApp } from "./availability-utils";

const builtIds = () => new Set(buildPlugins().map((plugin) => plugin.id));

/** Whether an app is in this build, on or off. Its admin settings answer from here, so a provider can be chosen before the app is switched on. */
export function isAppBuilt(appId: string): boolean {
	return builtIds().has(appId);
}

/** Whether an app is in this build, switched on, and enabled in Admin -> Modules. The one check behind routes, tools and jobs. */
export async function isAppAvailable(env: CloudflareEnv, appId: string): Promise<boolean> {
	const [states, enabledModules] = await Promise.all([
		getPluginStates(env),
		getEnabledModulesMap(env.DB),
	]);
	if (!isAppOn(catalog.available, builtIds(), states, appId)) return false;
	const modId = APP_ID_TO_MODULE_ID[appId];
	if (modId && enabledModules[modId] !== true) return false;
	return true;
}

/** The apps one account can open, from the account's own switches, plugin states, and admin module toggles (default: Drive only). */
export async function getVisibleApps(env: CloudflareEnv, user: { calendarEnabled?: boolean | null; driveEnabled?: boolean | null; role?: string | null }): Promise<MenuApp[]> {
	const [states, enabledModules] = await Promise.all([
		getPluginStates(env),
		getEnabledModulesMap(env.DB),
	]);
	const all = visibleApps(catalog.available, builtIds(), states, user);
	return all.filter((app) => {
		const modId = APP_ID_TO_MODULE_ID[app.id];
		if (!modId) return true;
		return enabledModules[modId] === true;
	});
}
