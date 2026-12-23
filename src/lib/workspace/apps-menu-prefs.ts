/*
 * Per-user customizable Apps Menu layout (server-synced in ep_user_apps_menu).
 * Supports pinning, drag-and-drop order, hiding apps (still reachable via
 * All apps / Ctrl+K), custom user folders, and default category grouping.
 */

// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { APP_ID_TO_MODULE_ID, MODULE_CATEGORY_MAP, type WorkspaceModuleCategory } from "./modules.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { deletePreference, getPreference, INSTANCE_SCOPE, setPreference } from "./preferences.ts";

export type AppsMenuFolder = {
	id: string;
	name: string;
	appIds: string[];
};

export type AppsMenuLayout = {
	pinned: string[];
	order: string[];
	hidden: string[];
	folders: AppsMenuFolder[];
};

export const EMPTY_APPS_MENU_LAYOUT: AppsMenuLayout = {
	pinned: [],
	order: [],
	hidden: [],
	folders: [],
};

export const APPS_MENU_CATEGORIES: { id: WorkspaceModuleCategory; labelEn: string; labelCs: string }[] = [
	{ id: "communication", labelEn: "Communication", labelCs: "Komunikace" },
	{ id: "office", labelEn: "Files & Office", labelCs: "Soubory & Office" },
	{ id: "productivity", labelEn: "Productivity", labelCs: "Produktivita" },
	{ id: "business", labelEn: "Business & Data", labelCs: "Byznys & Data" },
	{ id: "admin", labelEn: "Admin & Tools", labelCs: "Admin / Tvorba" },
];

export function appCategoryForId(appId: string): WorkspaceModuleCategory {
	if (appId === "app-overview") return "productivity";
	if (appId === "app-admin") return "admin";
	const modId = APP_ID_TO_MODULE_ID[appId];
	if (modId) return MODULE_CATEGORY_MAP[modId] ?? "productivity";
	return "productivity";
}

function cleanIdList(input: unknown, max = 100): string[] {
	if (!Array.isArray(input)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of input) {
		if (typeof item !== "string") continue;
		const id = item.trim();
		if (!id || id.length > 64 || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
		if (out.length >= max) break;
	}
	return out;
}

export function sanitizeAppsMenuLayout(raw: unknown): AppsMenuLayout {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ...EMPTY_APPS_MENU_LAYOUT, pinned: [], order: [], hidden: [], folders: [] };
	}
	const obj = raw as Record<string, unknown>;
	const pinned = cleanIdList(obj.pinned, 30);
	const order = cleanIdList(obj.order, 100);
	const hidden = cleanIdList(obj.hidden, 100);
	const folders: AppsMenuFolder[] = [];
	if (Array.isArray(obj.folders)) {
		const seenFolderIds = new Set<string>();
		for (const item of obj.folders) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const rec = item as Record<string, unknown>;
			const id = typeof rec.id === "string" ? rec.id.trim().slice(0, 64) : "";
			const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 48) : "";
			if (!id || !name || seenFolderIds.has(id)) continue;
			seenFolderIds.add(id);
			folders.push({ id, name, appIds: cleanIdList(rec.appIds, 40) });
			if (folders.length >= 20) break;
		}
	}
	return { pinned, order, hidden, folders };
}

type PrefsDb = Pick<D1Database, "prepare">;

export async function ensureAppsMenuTable(db: PrefsDb): Promise<void> {
	await ensureOnce(db, "ep_user_apps_menu", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_user_apps_menu (
					user_id VARCHAR(191) PRIMARY KEY,
					layout_json TEXT NOT NULL,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
	});
}

export async function getUserAppsMenuLayout(db: PrefsDb | undefined, userId: string): Promise<AppsMenuLayout> {
	if (!db || !userId) return sanitizeAppsMenuLayout(null);
	try {
		await ensureAppsMenuTable(db);
		const row = await db
			.prepare(`SELECT layout_json FROM ep_user_apps_menu WHERE user_id = ? LIMIT 1`)
			.bind(userId)
			.first<{ layout_json: string }>();
		if (!row?.layout_json) return sanitizeAppsMenuLayout(null);
		return sanitizeAppsMenuLayout(JSON.parse(row.layout_json));
	} catch {
		return sanitizeAppsMenuLayout(null);
	}
}

export async function saveUserAppsMenuLayout(db: PrefsDb, userId: string, layout: unknown): Promise<AppsMenuLayout> {
	await ensureAppsMenuTable(db);
	const clean = sanitizeAppsMenuLayout(layout);
	const now = Date.now();
	const json = JSON.stringify(clean);
	const existing = await db
		.prepare(`SELECT user_id FROM ep_user_apps_menu WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ user_id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_user_apps_menu SET layout_json = ?, updated_at = ? WHERE user_id = ?`)
			.bind(json, now, userId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_user_apps_menu (user_id, layout_json, updated_at) VALUES (?, ?, ?)`)
			.bind(userId, json, now)
			.run();
	}
	return clean;
}

export async function resetUserAppsMenuLayout(db: PrefsDb, userId: string): Promise<AppsMenuLayout> {
	await ensureAppsMenuTable(db);
	await db.prepare(`DELETE FROM ep_user_apps_menu WHERE user_id = ?`).bind(userId).run();
	return sanitizeAppsMenuLayout(null);
}

export const PREF_APPS_MENU_DEFAULT = "apps_menu_default";

/** Admin-configured instance default layout (users without their own). */
export async function getInstanceAppsMenuDefault(db: PrefsDb | undefined): Promise<AppsMenuLayout | null> {
	const raw = await getPreference<unknown>(db, INSTANCE_SCOPE, PREF_APPS_MENU_DEFAULT);
	return raw ? sanitizeAppsMenuLayout(raw) : null;
}

export async function setInstanceAppsMenuDefault(db: PrefsDb, layout: unknown): Promise<AppsMenuLayout> {
	const clean = sanitizeAppsMenuLayout(layout);
	await setPreference(db, INSTANCE_SCOPE, PREF_APPS_MENU_DEFAULT, clean);
	return clean;
}

export async function clearInstanceAppsMenuDefault(db: PrefsDb): Promise<void> {
	await deletePreference(db, INSTANCE_SCOPE, PREF_APPS_MENU_DEFAULT);
}

export type EffectiveAppsMenuLayout = { layout: AppsMenuLayout; source: "user" | "instance" | "empty" };

/** User layout wins; then the admin instance default; then empty. */
export async function getEffectiveAppsMenuLayout(db: PrefsDb | undefined, userId: string): Promise<EffectiveAppsMenuLayout> {
	if (db && userId) {
		try {
			await ensureAppsMenuTable(db);
			const row = await db
				.prepare(`SELECT layout_json FROM ep_user_apps_menu WHERE user_id = ? LIMIT 1`)
				.bind(userId)
				.first<{ layout_json: string }>();
			if (row?.layout_json) return { layout: sanitizeAppsMenuLayout(JSON.parse(row.layout_json)), source: "user" };
		} catch { /* fall through to the instance default */ }
	}
	const instance = await getInstanceAppsMenuDefault(db);
	if (instance) return { layout: instance, source: "instance" };
	return { layout: sanitizeAppsMenuLayout(null), source: "empty" };
}
