import { getPluginStates } from "@/lib/plugins/state";
import { buildPlugins } from "@/lib/plugins/host";
import { catalog } from "@/lib/plugins/sync";
import { APP_ID_TO_MODULE_ID, getEnabledModulesMap } from "@/lib/workspace/modules";
import { getUserModuleAccessMap } from "@/lib/workspace/module-access";
import { hasAccountingAccess } from "@/lib/accounting/service";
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
export async function getVisibleApps(env: CloudflareEnv, user: { id?: string; calendarEnabled?: boolean | null; driveEnabled?: boolean | null; role?: string | null; isPrimaryAdmin?: boolean | null }): Promise<MenuApp[]> {
	const [states, enabledModules, accessMap] = await Promise.all([
		getPluginStates(env),
		getEnabledModulesMap(env.DB),
		getUserModuleAccessMap(env.DB, user),
	]);
	// OpenAccounting additionally supports legacy admin-selected list alongside the central matrix.
	const legacyAccountingAccess = enabledModules.accounting === true && user.role !== "admin" && user.id
		? await hasAccountingAccess(env.DB, { id: user.id, role: user.role }).catch(() => false)
		: false;
	const accountingAccess = accessMap.accounting !== "none" || legacyAccountingAccess;
	// Same legacy bridge for warehouse members (keeper/manager list).
	const legacyWarehouseAccess = enabledModules.warehouse === true && user.role !== "admin" && user.id && accessMap.warehouse === "none"
		? await env.DB.prepare("SELECT role FROM ep_warehouse_members WHERE user_id = ? LIMIT 1").bind(user.id).first().then((row) => Boolean(row)).catch(() => false)
		: false;
	const crmAccess = accessMap.crm !== "none";
	const all = visibleApps(catalog.available, builtIds(), states, { ...user, accountingAccess, crmAccess });
	return all.filter((app) => {
		const modId = APP_ID_TO_MODULE_ID[app.id];
		if (!modId) return true;
		if (enabledModules[modId] !== true) return false;
		if (modId === "accounting") return accountingAccess;
		if (modId === "warehouse") return accessMap.warehouse !== "none" || legacyWarehouseAccess;
		return accessMap[modId] !== "none";
	});
}
