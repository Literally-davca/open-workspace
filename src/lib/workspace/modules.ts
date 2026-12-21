// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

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
	| "sites"
	| "keep"
	| "tasks"
	| "booking"
	| "automate"
	| "mind"
	| "sign"
	| "guard"
	| "vault"
	| "market"
	| "tables"
	| "warehouse"
	| "whiteboard"
	| "crm"
	| "accounting"
	| "dashboards"
	| "pdfcraft"
	| "figcraft"
	| "photocraft"
	| "vectorcraft"
	| "designcraft";

export type WorkspaceModuleCategory = "communication" | "office" | "productivity" | "business" | "admin";

export type WorkspaceModuleDef = {
	id: WorkspaceModuleId;
	name: string;
	description: string;
	category?: WorkspaceModuleCategory;
	defaultEnabled: boolean;
	appId?: string;
	/** Admin settings only: never listed among the apps (launcher, apps menu, Ctrl+K, right rail). */
	adminOnly?: boolean;
	/** Hard-disabled in code: cannot be enabled until this flag is removed, whatever the DB says. */
	unavailable?: boolean;
	unavailableReason?: string;
};

export const MODULE_CATEGORY_MAP: Record<WorkspaceModuleId, WorkspaceModuleCategory> = {
	mail: "communication",
	chat: "communication",
	meet: "communication",
	calendar: "communication",
	contacts: "communication",
	booking: "communication",
	drive: "office",
	docs: "office",
	sheets: "office",
	slides: "office",
	pdfcraft: "office",
	figcraft: "office",
	photocraft: "office",
	vectorcraft: "office",
	designcraft: "office",
	keep: "productivity",
	tasks: "productivity",
	forms: "productivity",
	sites: "productivity",
	mind: "productivity",
	whiteboard: "productivity",
	sign: "productivity",
	automate: "productivity",
	tables: "business",
	crm: "business",
	warehouse: "business",
	accounting: "business",
	dashboards: "business",
	market: "admin",
	guard: "admin",
	vault: "admin",
};

/** By default, ONLY Drive is enabled. Admins enable any additional modules they want in Admin -> Plugins / Modules. */
export const WORKSPACE_MODULES: WorkspaceModuleDef[] = [
	{ id: "drive", name: "OpenDrive & Shared Drives", description: "Files, folders, Shared Drives, version history, and WebDAV mount", defaultEnabled: true, appId: "app-drive" },
	{ id: "mail", name: "OpenMail", description: "Email client, threads, labels, templates, JMAP & IMAP", defaultEnabled: false, appId: "app-email" },
	{ id: "docs", name: "OpenDocs (TipTap + WordCraft WASM)", description: "Rich documents, templates, PDF export & pure-Rust WordCraft .docx engine", defaultEnabled: false, appId: "app-docs" },
	{ id: "sheets", name: "OpenSheets (Univer + GridCraft WASM)", description: "Spreadsheets (400+ formulas), CSV export & pure-Rust GridCraft .xlsx engine", defaultEnabled: false, appId: "app-sheets" },
	{ id: "slides", name: "OpenSlides (Native + DeckCraft WASM)", description: "Native presentation builder & pure-Rust DeckCraft .pptx engine", defaultEnabled: false, appId: "app-slides" },
	{ id: "pdfcraft", name: "OpenPDF (PdfCraft WASM)", description: "Pure-Rust WebAssembly PDF reader, annotator & editor (0 MB server RAM)", defaultEnabled: false, appId: "app-pdfcraft" },
	{ id: "calendar", name: "OpenCal", description: "Personal & team calendars, Find a Time, CalDAV sync", defaultEnabled: false, appId: "app-calendar" },
	{ id: "contacts", name: "OpenContacts", description: "Personal contacts, Org Directory, shared contacts, CardDAV sync", defaultEnabled: false, appId: "app-contacts" },
	{ id: "meet", name: "OpenMeet", description: "Lightweight WebRTC video meetings via LiveKit", defaultEnabled: false, appId: "app-meet" },
	{ id: "chat", name: "OpenChat", description: "Native Spaces/channels and Direct Messages", defaultEnabled: false, appId: "app-chat" },
	{ id: "forms", name: "OpenForms", description: "Native form builder, public responder links & CSV response export", defaultEnabled: false, appId: "app-forms" },
	{ id: "sites", name: "OpenSites", description: "Block-built websites & intranet pages, internal or public, with custom domains", defaultEnabled: false, appId: "app-sites" },
	{ id: "keep", name: "OpenKeep", description: "Quick notes, checklists, labels, reminders & right companion panel", defaultEnabled: false, appId: "app-keep" },
	{ id: "tasks", name: "OpenTasks", description: "Task lists, due dates, email linking & right companion panel", defaultEnabled: false, appId: "app-tasks" },
	{ id: "booking", name: "OpenBooking", description: "Public appointment scheduling pages", defaultEnabled: false, appId: "app-booking" },
	{ id: "automate", name: "OpenAutomate", description: "Automation flows across mail, Drive, forms, calendar, tasks and Chat, with approvals and AI steps", defaultEnabled: false, appId: "app-automate" },
	{ id: "mind", name: "OpenMind", description: "Realtime mind maps stored as .openmind files in Drive, with templates and branch conversion to tasks/documents", defaultEnabled: false, appId: "app-mind" },
	// OpenSign is completely disabled (David, 2026-12-20) until there is a signing authority / certification behind it: no app tile, the module cannot be switched on, and every gate answers as if it were off. The code stays dormant for that day.
	{ id: "sign", name: "OpenSign", description: "Simple electronic signatures on PDF documents, with external signers, reminders and an audit certificate", defaultEnabled: false, unavailable: true, unavailableReason: "Disabled until a signing authority / certification is in place." },
	// OpenGuard and OpenVault are admin settings, not apps (David, 2026-12-20): plugin toggles here, screens under Admin, no app tile.
	{ id: "guard", name: "OpenGuard", description: "Data loss prevention for mail, Drive, Chat and forms, with OCR scanning and admin rules", defaultEnabled: false, adminOnly: true },
	{ id: "vault", name: "OpenVault", description: "Retention policies, legal holds, archive search and eDiscovery export", defaultEnabled: false, adminOnly: true },
	{ id: "market", name: "OpenMarket", description: "Curated add-on catalog and private instance add-ons with scoped API tokens", defaultEnabled: false, appId: "app-market" },
	{ id: "tables", name: "OpenTables", description: "Relational tables like Airtable: bases, typed columns, linked records, kanban/calendar/gallery views, sharing and CSV", defaultEnabled: false, appId: "app-tables" },
	{ id: "warehouse", name: "OpenWarehouse", description: "Stock management: multiple warehouses, items with SKU/EAN barcodes, locations, movements ledger, transfers, stocktakes and low-stock alerts", defaultEnabled: false, appId: "app-warehouse" },
	// Whiteboard is still in the thinking phase (David, 2026-12-20): listed in Admin -> Plugins as unavailable like OpenSign, no app tile, cannot be switched on. No code behind it yet.
	{ id: "whiteboard", name: "OpenWhiteboard", description: "Collaborative whiteboard for sketches, diagrams and workshops", defaultEnabled: false, unavailable: true, unavailableReason: "Still in the thinking phase — not available yet." },
	// CRM, accounting and dashboards moved here from the OpenMarket catalog
	// (David, 2026-12-20) and shipped in patch44 (2026-12-21): first-party
	// product areas, not add-ons. OpenMarket keeps integrations/extensions
	// of external services only. CRM is for administrators; dashboards show
	// instance data to admins and personal/team data to everyone else;
	// accounting is for admins plus users an admin selects in its settings.
	{ id: "crm", name: "OpenCRM", description: "Companies, contacts, deals and support tickets for administrators, linked to contacts, mail threads, calendar and tasks", defaultEnabled: false, appId: "app-crm" },
	{ id: "accounting", name: "OpenAccounting", description: "Issued/received invoices, income & expenses, QR payments and ISDOC/CSV exports for admins and selected users", defaultEnabled: false, appId: "app-accounting" },
	{ id: "dashboards", name: "OpenDashboards", description: "Saved dashboards over tasks, calendar, Drive, forms, AI usage and tables; instance data for admins, personal/team for everyone else, optional e-mail reports", defaultEnabled: false, appId: "app-dashboards" },
	{ id: "figcraft", name: "FigCraft (Design & Whiteboard WASM)", description: "Collaborative interface design & prototyping in WebAssembly", defaultEnabled: false, appId: "app-figcraft" },
	{ id: "photocraft", name: "PhotoCraft (Photo Editor WASM)", description: "Non-destructive raster photo editor in WebAssembly", defaultEnabled: false, appId: "app-photocraft" },
	{ id: "vectorcraft", name: "VectorCraft (Vector Studio WASM)", description: "Precision SVG & vector illustration studio in WebAssembly", defaultEnabled: false, appId: "app-vectorcraft" },
	{ id: "designcraft", name: "DesignCraft (Layout Studio WASM)", description: "Page layout & print design studio in WebAssembly", defaultEnabled: false, appId: "app-designcraft" },
];

export const APP_ID_TO_MODULE_ID: Record<string, WorkspaceModuleId> = Object.fromEntries(
	WORKSPACE_MODULES.filter((m) => m.appId).map((m) => [m.appId as string, m.id]),
) as Record<string, WorkspaceModuleId>;

/**
 * Which module owns a workspace surface kind, for API routes that serve
 * several kinds from one endpoint (files, templates, media). The editor
 * pages are gated per module; these routes must apply the same gate, or a
 * disabled module stays fully usable by calling the API directly.
 */
export const WORKSPACE_KIND_MODULE: Record<string, WorkspaceModuleId> = {
	doc: "docs",
	sheet: "sheets",
	slide: "slides",
	form: "forms",
	task: "tasks",
	keep: "keep",
	chat: "chat",
	mind: "mind",
};

/** Modules whose screens embed the shared workspace media picker. */
export const WORKSPACE_MEDIA_MODULES: WorkspaceModuleId[] = [
	"docs",
	"sheets",
	"slides",
	"keep",
	"tasks",
	"chat",
	"forms",
	"sites",
	"meet",
];

export function defaultEnabledModulesMap(): Record<WorkspaceModuleId, boolean> {
	const map = {} as Record<WorkspaceModuleId, boolean>;
	for (const mod of WORKSPACE_MODULES) {
		map[mod.id] = mod.defaultEnabled && !mod.unavailable;
	}
	return map;
}

/** Whether a module is hard-disabled in code and can never be switched on. */
export function isWorkspaceModuleUnavailable(moduleId: WorkspaceModuleId): boolean {
	return WORKSPACE_MODULES.some((mod) => mod.id === moduleId && mod.unavailable);
}

type ModuleDb = Pick<D1Database, "prepare">;

export async function ensureWorkspaceModulesTable(db: ModuleDb): Promise<void> {
	// Runs on the hot path of nearly every page/API request (module gates);
	// the DDL only needs to happen once per process.
	await ensureOnce(db, "ep_workspace_modules", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_workspace_modules (
					module_id TEXT PRIMARY KEY,
					enabled INTEGER NOT NULL DEFAULT 0,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
	});
}

// The enabled-modules map is read by every module gate and several API
// routes per navigation; cache it briefly per DB binding (same pattern as
// plugin states) and invalidate on toggle below.
const MODULES_CACHE_MS = 15_000;
const modulesCache = new WeakMap<object, { at: number; map: Record<WorkspaceModuleId, boolean> }>();

export async function getEnabledModulesMap(db: ModuleDb | undefined): Promise<Record<WorkspaceModuleId, boolean>> {
	if (!db) return defaultEnabledModulesMap();
	const cached = modulesCache.get(db);
	if (cached && Date.now() - cached.at < MODULES_CACHE_MS) return { ...cached.map };
	const map = defaultEnabledModulesMap();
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
		// A hard-disabled module stays off even if an older deployment had it
		// switched on in the DB (OpenSign, until a signing authority exists).
		for (const mod of WORKSPACE_MODULES) {
			if (mod.unavailable) map[mod.id] = false;
		}
		modulesCache.set(db, { at: Date.now(), map });
	} catch {
		// Return defaults if DB is unavailable.
	}
	return { ...map };
}

export async function isWorkspaceModuleEnabled(
	db: ModuleDb | undefined,
	moduleId: WorkspaceModuleId,
): Promise<boolean> {
	const map = await getEnabledModulesMap(db);
	return map[moduleId] === true;
}

/**
 * Whether the shared media pipeline may be used for a picker context.
 * A named context needs its own module — except Meet chat images, which
 * arrive as context "chat" with a "meet:<code>" context id and must work
 * while OpenChat is off. No context at all still needs at least one
 * media-capable module on, so the pipeline (and paid AI generation) is
 * not reachable with every module disabled.
 */
export async function isWorkspaceMediaContextEnabled(
	db: ModuleDb | undefined,
	contextType: string | null | undefined,
	contextId?: string | null,
): Promise<boolean> {
	if (contextType === "chat" && contextId?.startsWith("meet:")) {
		return isWorkspaceModuleEnabled(db, "meet");
	}
	const moduleId = contextType ? WORKSPACE_KIND_MODULE[contextType] : undefined;
	if (moduleId) return isWorkspaceModuleEnabled(db, moduleId);
	const map = await getEnabledModulesMap(db);
	return WORKSPACE_MEDIA_MODULES.some((id) => map[id] === true);
}

export async function setWorkspaceModuleEnabled(
	db: ModuleDb,
	moduleId: WorkspaceModuleId,
	enabled: boolean,
): Promise<Record<WorkspaceModuleId, boolean>> {
	// Hard-disabled modules cannot be switched on; turning one off is fine.
	if (enabled && isWorkspaceModuleUnavailable(moduleId)) enabled = false;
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
	modulesCache.delete(db);
	return getEnabledModulesMap(db);
}
