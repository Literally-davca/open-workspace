/*
 * Central two-layer module access matrix:
 *   Layer 1: global module enable toggle (ep_workspace_modules)
 *   Layer 2: module x (role | group | user) -> none | read | write | manager
 *
 * Precedence: explicit user grant > highest matching group grant > role grant > default.
 * Default when no grant matches (patch46, segment A):
 *   - primary_admin / admin -> manager
 *   - business modules (crm, dashboards, accounting, warehouse) and the
 *     admin-only / unavailable modules (guard, vault, sign, whiteboard)
 *     -> none for non-admins (admin-only by default on enable)
 *   - every ordinary module -> write for signed-in members, so enabling
 *     e.g. OpenTasks does not hide it from everyone until an admin writes
 *     grants; an explicit grant (user > group > role) can still lower it
 *     to read/none
 *   - guests -> write on drive only (shared-item collaboration), none else
 */

// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { resolveWorkspaceRole, type WorkspaceRole } from "../auth/roles.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { WORKSPACE_MODULES, type WorkspaceModuleId } from "./modules.ts";

export const MODULE_ACCESS_LEVELS = ["none", "read", "write", "manager"] as const;
export type ModuleAccessLevel = (typeof MODULE_ACCESS_LEVELS)[number];

export const MODULE_SUBJECT_TYPES = ["role", "group", "user"] as const;
export type ModuleSubjectType = (typeof MODULE_SUBJECT_TYPES)[number];

const LEVEL_RANK: Record<ModuleAccessLevel, number> = {
	none: 0,
	read: 1,
	write: 2,
	manager: 3,
};

export type ModuleAccessGrant = {
	id: string;
	moduleId: WorkspaceModuleId;
	subjectType: ModuleSubjectType;
	subjectId: string;
	level: ModuleAccessLevel;
	updatedAt: number;
};

export type AccessSubjectUser = {
	id?: string | null;
	role?: string | null;
	isPrimaryAdmin?: boolean | null;
	groupIds?: string[] | null;
};

/** Modules a non-admin only reaches through an explicit grant (or a legacy membership list). */
export const ADMIN_ONLY_DEFAULT_MODULES: ReadonlySet<WorkspaceModuleId> = new Set([
	"crm", "dashboards", "accounting", "warehouse", "guard", "vault", "sign", "whiteboard",
]);

export function defaultModuleAccessLevel(user: AccessSubjectUser, moduleId: WorkspaceModuleId): ModuleAccessLevel {
	const role = resolveWorkspaceRole({ role: user.role, isPrimaryAdmin: user.isPrimaryAdmin });
	if (role === "primary_admin" || role === "admin") return "manager";
	if (ADMIN_ONLY_DEFAULT_MODULES.has(moduleId)) return "none";
	if (role === "guest") return moduleId === "drive" ? "write" : "none";
	return "write";
}

export type ModuleAccessResolution = {
	level: ModuleAccessLevel;
	/** True when a user/group/role grant (or admin role) decided, false for the built-in default. */
	explicit: boolean;
	source: "admin" | "user" | "group" | "role" | "default";
};

const READ_ONLY_POST_SUFFIXES = ["/search", "/lookup", "/export", "/query", "/preview", "/free-busy"];

/**
 * Minimum level an HTTP request needs: reads are read, mutations are write.
 * A few POST endpoints only read (search/export/lookup…); they stay usable
 * with a read grant. `manager` is never derived from the method — routes
 * that need it ask explicitly.
 */
export function requiredLevelForRequest(request: { method: string; url?: string }): "read" | "write" {
	const method = request.method.toUpperCase();
	if (method === "GET" || method === "HEAD" || method === "OPTIONS") return "read";
	if (method === "POST" && request.url) {
		try {
			const path = new URL(request.url).pathname.replace(/\/+$/, "");
			if (READ_ONLY_POST_SUFFIXES.some((suffix) => path.endsWith(suffix))) return "read";
		} catch { /* relative or malformed URL: fall through to write */ }
	}
	return "write";
}

export function accessLevelAtLeast(actual: ModuleAccessLevel, required: ModuleAccessLevel): boolean {
	return LEVEL_RANK[actual] >= LEVEL_RANK[required];
}

export function isValidAccessLevel(value: string): value is ModuleAccessLevel {
	return (MODULE_ACCESS_LEVELS as readonly string[]).includes(value);
}

export function isValidSubjectType(value: string): value is ModuleSubjectType {
	return (MODULE_SUBJECT_TYPES as readonly string[]).includes(value);
}

/**
 * Pure resolver used by runtime checks and unit tests.
 * Precedence: user grant > highest matching group grant > role grant > default.
 */
export function resolveModuleAccessDetailed(
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
	grants: readonly ModuleAccessGrant[],
): ModuleAccessResolution {
	const workspaceRole: WorkspaceRole = resolveWorkspaceRole({
		role: user.role,
		isPrimaryAdmin: user.isPrimaryAdmin,
	});
	// Primary admins and workspace admins always retain manager access to enabled modules.
	if (workspaceRole === "primary_admin" || workspaceRole === "admin") {
		return { level: "manager", explicit: true, source: "admin" };
	}

	const forModule = grants.filter((g) => g.moduleId === moduleId);

	// 1. Explicit per-user grant (highest precedence, can elevate or revoke to 'none')
	if (user.id) {
		const userGrant = forModule.find((g) => g.subjectType === "user" && g.subjectId === user.id);
		if (userGrant) return { level: userGrant.level, explicit: true, source: "user" };
	}

	// 2. Group grants (if the user belongs to multiple groups, pick the highest granted level)
	const groupIds = user.groupIds ?? [];
	if (groupIds.length > 0) {
		const groupSet = new Set(groupIds);
		const matchingGroups = forModule.filter((g) => g.subjectType === "group" && groupSet.has(g.subjectId));
		if (matchingGroups.length > 0) {
			return {
				level: matchingGroups.reduce<ModuleAccessLevel>(
					(best, g) => (LEVEL_RANK[g.level] > LEVEL_RANK[best] ? g.level : best),
					"none",
				),
				explicit: true,
				source: "group",
			};
		}
	}

	// 3. Role grant
	const roleGrant = forModule.find((g) => g.subjectType === "role" && g.subjectId === workspaceRole);
	if (roleGrant) return { level: roleGrant.level, explicit: true, source: "role" };

	// 4. Built-in default (see header): ordinary modules write, business none.
	return { level: defaultModuleAccessLevel(user, moduleId), explicit: false, source: "default" };
}

export function resolveModuleAccess(
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
	grants: readonly ModuleAccessGrant[],
): ModuleAccessLevel {
	return resolveModuleAccessDetailed(user, moduleId, grants).level;
}

type AccessDb = Pick<D1Database, "prepare">;

export async function ensureModuleAccessTable(db: AccessDb): Promise<void> {
	await ensureOnce(db, "ep_module_access", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_module_access (
					id VARCHAR(191) PRIMARY KEY,
					module_id VARCHAR(64) NOT NULL,
					subject_type VARCHAR(16) NOT NULL,
					subject_id VARCHAR(191) NOT NULL,
					level VARCHAR(16) NOT NULL DEFAULT 'none',
					updated_at BIGINT NOT NULL,
					UNIQUE (module_id, subject_type, subject_id)
				)`,
			)
			.run();
	});
}

const ACCESS_CACHE_MS = 15_000;
const accessCache = new WeakMap<object, { at: number; grants: ModuleAccessGrant[] }>();

export function invalidateModuleAccessCache(db: AccessDb): void {
	accessCache.delete(db);
}

const VALID_MODULE_IDS = new Set<string>(WORKSPACE_MODULES.map((m) => m.id));

export async function listModuleAccessGrants(db: AccessDb | undefined): Promise<ModuleAccessGrant[]> {
	if (!db) return [];
	const cached = accessCache.get(db);
	if (cached && Date.now() - cached.at < ACCESS_CACHE_MS) return cached.grants;
	try {
		await ensureModuleAccessTable(db);
		const { results } = await db
			.prepare(`SELECT id, module_id, subject_type, subject_id, level, updated_at FROM ep_module_access ORDER BY module_id, subject_type, subject_id`)
			.all<{ id: string; module_id: string; subject_type: string; subject_id: string; level: string; updated_at: number }>();
		const grants: ModuleAccessGrant[] = (results ?? [])
			.filter((r) => VALID_MODULE_IDS.has(r.module_id) && isValidSubjectType(r.subject_type) && isValidAccessLevel(r.level))
			.map((r) => ({
				id: r.id,
				moduleId: r.module_id as WorkspaceModuleId,
				subjectType: r.subject_type as ModuleSubjectType,
				subjectId: r.subject_id,
				level: r.level as ModuleAccessLevel,
				updatedAt: Number(r.updated_at),
			}));
		accessCache.set(db, { at: Date.now(), grants });
		return grants;
	} catch {
		return [];
	}
}

export async function upsertModuleAccessGrant(
	db: AccessDb,
	input: {
		id: string;
		moduleId: WorkspaceModuleId;
		subjectType: ModuleSubjectType;
		subjectId: string;
		level: ModuleAccessLevel;
	},
): Promise<ModuleAccessGrant[]> {
	await ensureModuleAccessTable(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT id FROM ep_module_access WHERE module_id = ? AND subject_type = ? AND subject_id = ? LIMIT 1`)
		.bind(input.moduleId, input.subjectType, input.subjectId)
		.first<{ id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_module_access SET level = ?, updated_at = ? WHERE id = ?`)
			.bind(input.level, now, existing.id)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_module_access (id, module_id, subject_type, subject_id, level, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.bind(input.id, input.moduleId, input.subjectType, input.subjectId, input.level, now)
			.run();
	}
	invalidateModuleAccessCache(db);
	return listModuleAccessGrants(db);
}

export async function deleteModuleAccessGrant(db: AccessDb, id: string): Promise<ModuleAccessGrant[]> {
	await ensureModuleAccessTable(db);
	await db.prepare(`DELETE FROM ep_module_access WHERE id = ?`).bind(id).run();
	invalidateModuleAccessCache(db);
	return listModuleAccessGrants(db);
}

const groupCache = new WeakMap<object, Map<string, { at: number; groupIds: string[] }>>();

/**
 * The org groups (ep_org_group_members) a user belongs to. Callers almost
 * never pass groupIds themselves, so every DB-backed check loads them here;
 * without this, group grants in the matrix silently never applied.
 * Cached briefly per DB binding, like the grants themselves.
 */
export async function getUserGroupIds(db: AccessDb | undefined, userId: string | null | undefined): Promise<string[]> {
	if (!db || !userId) return [];
	let perDb = groupCache.get(db);
	if (!perDb) { perDb = new Map(); groupCache.set(db, perDb); }
	const cached = perDb.get(userId);
	if (cached && Date.now() - cached.at < ACCESS_CACHE_MS) return cached.groupIds;
	try {
		const { results } = await db
			.prepare(`SELECT group_id FROM ep_org_group_members WHERE user_id = ? LIMIT 200`)
			.bind(userId)
			.all<{ group_id: string }>();
		const groupIds = (results ?? []).map((r) => r.group_id).filter(Boolean);
		perDb.set(userId, { at: Date.now(), groupIds });
		return groupIds;
	} catch {
		// Org tables may not exist yet on a fresh install: no groups, not an error.
		return [];
	}
}

export function invalidateUserGroupCache(db: AccessDb): void {
	groupCache.delete(db);
}

/** Fills in groupIds from the DB when the caller did not supply them. */
export async function withUserGroups<T extends AccessSubjectUser>(db: AccessDb | undefined, user: T): Promise<T> {
	if (user.groupIds !== undefined && user.groupIds !== null) return user;
	if (!user.id) return user;
	return { ...user, groupIds: await getUserGroupIds(db, user.id) };
}

export async function getUserModuleAccessDetailed(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
): Promise<ModuleAccessResolution> {
	const [grants, enriched] = await Promise.all([listModuleAccessGrants(db), withUserGroups(db, user)]);
	return resolveModuleAccessDetailed(enriched, moduleId, grants);
}

export async function getUserModuleAccess(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
): Promise<ModuleAccessLevel> {
	return (await getUserModuleAccessDetailed(db, user, moduleId)).level;
}

export async function hasModuleAccess(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
	minLevel: Exclude<ModuleAccessLevel, "none"> = "read",
): Promise<boolean> {
	const level = await getUserModuleAccess(db, user, moduleId);
	return accessLevelAtLeast(level, minLevel);
}

/**
 * One-call API guard: resolves the level (groups included) and compares it
 * with what the request needs (derived from the method unless given).
 */
export async function checkModuleAccess(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
	required: Exclude<ModuleAccessLevel, "none"> | { method: string; url?: string },
): Promise<ModuleAccessResolution & { allowed: boolean; required: Exclude<ModuleAccessLevel, "none"> }> {
	const minLevel = typeof required === "string" ? required : requiredLevelForRequest(required);
	const resolution = await getUserModuleAccessDetailed(db, user, moduleId);
	return { ...resolution, required: minLevel, allowed: accessLevelAtLeast(resolution.level, minLevel) };
}

export async function getUserModuleAccessMap(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
): Promise<Record<WorkspaceModuleId, ModuleAccessLevel>> {
	const [grants, enriched] = await Promise.all([listModuleAccessGrants(db), withUserGroups(db, user)]);
	const map = {} as Record<WorkspaceModuleId, ModuleAccessLevel>;
	for (const mod of WORKSPACE_MODULES) {
		map[mod.id] = resolveModuleAccess(enriched, mod.id, grants);
	}
	return map;
}

/**
 * API path -> owning module for the ordinary modules that have no shared
 * http guard of their own (enforced centrally in src/proxy.ts). Modules
 * with a guard (crm, warehouse, dashboards, accounting, tables, automate,
 * market, sites, mind, guard, vault, sign) return null here so they are
 * never double-gated, and public endpoints (form submit/upload, public
 * booking page) are excluded. Only explicit grants can restrict these
 * modules (default is write), so the proxy skips the session lookup
 * entirely while no grant exists for the module.
 */
const API_MODULE_PREFIXES: [string, WorkspaceModuleId][] = [
	["/api/drive", "drive"],
	["/api/shared-files", "drive"],
	["/api/uploads", "drive"],
	["/api/mail", "mail"],
	["/api/messages", "mail"],
	["/api/drafts", "mail"],
	["/api/send", "mail"],
	["/api/folders", "mail"],
	["/api/email-client", "mail"],
	["/api/follow-ups", "mail"],
	["/api/calendar", "calendar"],
	["/api/contacts", "contacts"],
	["/api/workspace/chat", "chat"],
	["/api/workspace/meet", "meet"],
	["/api/calls", "meet"],
	["/api/workspace/keep", "keep"],
	["/api/workspace/tasks", "tasks"],
	["/api/workspace/mini-calendar", "calendar"],
	["/api/workspace/location-reminders", "tasks"],
];

export function moduleIdForApiPath(pathname: string, searchParams?: URLSearchParams): WorkspaceModuleId | null {
	if (/^\/api\/workspace\/forms\/[^/]+\/(submit|upload)$/.test(pathname)) return null;
	if (pathname.startsWith("/api/workspace/forms")) return "forms";
	if (pathname === "/api/booking" || pathname.startsWith("/api/booking/bookings") || pathname.startsWith("/api/booking/settings")) return "booking";
	if (pathname.startsWith("/api/workspace/files") || pathname.startsWith("/api/workspace/templates")) {
		const kind = searchParams?.get("kind") ?? "";
		const map: Record<string, WorkspaceModuleId> = { doc: "docs", sheet: "sheets", slide: "slides", form: "forms", task: "tasks", keep: "keep", mind: "mind" };
		return map[kind] ?? null;
	}
	for (const [prefix, moduleId] of API_MODULE_PREFIXES) {
		if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return moduleId;
	}
	return null;
}
