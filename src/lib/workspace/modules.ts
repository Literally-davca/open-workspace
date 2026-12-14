export type WorkspaceModuleId =
	| "drive"
	| "mail"
	| "docs"
	| "sheets"
	| "slides"
	| "calendar"
	| "contacts"
	| "meet"
	| "chat"
	| "forms"
	| "keep"
	| "tasks"
	| "booking";

export type WorkspaceModuleDef = {
	id: WorkspaceModuleId;
	name: string;
	description: string;
	defaultEnabled: boolean;
	appId?: string;
};

/** By default, ONLY Drive is enabled. Admins enable any additional modules they want in Admin -> Plugins / Modules. */
export const WORKSPACE_MODULES: WorkspaceModuleDef[] = [
	{ id: "drive", name: "Drive & Shared Drives", description: "Files, folders, Shared Drives, version history, and WebDAV mount", defaultEnabled: true, appId: "app-drive" },
	{ id: "mail", name: "Mail", description: "Email client, threads, labels, templates, JMAP & IMAP", defaultEnabled: false, appId: "app-email" },
	{ id: "docs", name: "Docs", description: "TipTap rich documents, templates, PDF export & Collabora WOPI", defaultEnabled: false, appId: "app-docs" },
	{ id: "sheets", name: "Sheets", description: "Univer spreadsheets (400+ formulas), templates & Collabora WOPI", defaultEnabled: false, appId: "app-sheets" },
	{ id: "slides", name: "Slides", description: "Presentations via Collabora Online WOPI & templates", defaultEnabled: false, appId: "app-slides" },
	{ id: "calendar", name: "Calendar", description: "Personal & team calendars, Find a Time, CalDAV sync", defaultEnabled: false, appId: "app-calendar" },
	{ id: "contacts", name: "Contacts", description: "Personal contacts, Org Directory, shared contacts, CardDAV sync", defaultEnabled: false, appId: "app-contacts" },
	{ id: "meet", name: "Meet", description: "Lightweight WebRTC video meetings via LiveKit", defaultEnabled: false, appId: "app-meet" },
	{ id: "chat", name: "Chat", description: "Native Spaces/channels and Direct Messages", defaultEnabled: false, appId: "app-chat" },
	{ id: "forms", name: "Forms", description: "Integration link to Form Forge", defaultEnabled: false, appId: "app-forms" },
	{ id: "keep", name: "Keep", description: "Quick notes, colors, pinning & right companion panel", defaultEnabled: false, appId: "app-keep" },
	{ id: "tasks", name: "Tasks", description: "Task lists, due dates, email linking & right companion panel", defaultEnabled: false, appId: "app-tasks" },
	{ id: "booking", name: "Booking", description: "Public appointment scheduling pages", defaultEnabled: false, appId: "app-booking" },
];

export const APP_ID_TO_MODULE_ID: Record<string, WorkspaceModuleId> = Object.fromEntries(
	WORKSPACE_MODULES.filter((m) => m.appId).map((m) => [m.appId as string, m.id]),
) as Record<string, WorkspaceModuleId>;

export function defaultEnabledModulesMap(): Record<WorkspaceModuleId, boolean> {
	const map = {} as Record<WorkspaceModuleId, boolean>;
	for (const mod of WORKSPACE_MODULES) {
		map[mod.id] = mod.defaultEnabled;
	}
	return map;
}

type ModuleDb = Pick<D1Database, "prepare">;

export async function ensureWorkspaceModulesTable(db: ModuleDb): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_workspace_modules (
				module_id TEXT PRIMARY KEY,
				enabled INTEGER NOT NULL DEFAULT 0,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

export async function getEnabledModulesMap(db: ModuleDb | undefined): Promise<Record<WorkspaceModuleId, boolean>> {
	const map = defaultEnabledModulesMap();
	if (!db) return map;
	try {
		await ensureWorkspaceModulesTable(db);
		const { results } = await db
			.prepare(`SELECT module_id, enabled FROM ep_workspace_modules`)
			.all<{ module_id: string; enabled: number }>();
		for (const row of results ?? []) {
			if (row.module_id in map) {
				map[row.module_id as WorkspaceModuleId] = Boolean(row.enabled);
			}
		}
	} catch {
		// Return defaults if DB is unavailable.
	}
	return map;
}

export async function isWorkspaceModuleEnabled(
	db: ModuleDb | undefined,
	moduleId: WorkspaceModuleId,
): Promise<boolean> {
	const map = await getEnabledModulesMap(db);
	return map[moduleId] === true;
}

export async function setWorkspaceModuleEnabled(
	db: ModuleDb,
	moduleId: WorkspaceModuleId,
	enabled: boolean,
): Promise<Record<WorkspaceModuleId, boolean>> {
	await ensureWorkspaceModulesTable(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT module_id FROM ep_workspace_modules WHERE module_id = ? LIMIT 1`)
		.bind(moduleId)
		.first<{ module_id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_workspace_modules SET enabled = ?, updated_at = ? WHERE module_id = ?`)
			.bind(enabled ? 1 : 0, now, moduleId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_workspace_modules (module_id, enabled, updated_at) VALUES (?, ?, ?)`)
			.bind(moduleId, enabled ? 1 : 0, now)
			.run();
	}
	return getEnabledModulesMap(db);
}
