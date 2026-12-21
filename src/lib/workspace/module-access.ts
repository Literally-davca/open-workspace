/*
 * Central two-layer module access matrix:
 *   Layer 1: global module enable toggle (ep_workspace_modules)
 *   Layer 2: module x (role | group | user) -> none | read | write | manager
 *
 * Precedence: explicit user grant > highest matching group grant > role grant > default.
 * Default when no grant matches:
 *   - primary_admin / admin -> manager
 *   - drive (default-enabled core module) -> write
 *   - all other modules -> none (admin-only by default on enable; admin grants roles/groups/users)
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
export function resolveModuleAccess(
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
	grants: readonly ModuleAccessGrant[],
): ModuleAccessLevel {
	const workspaceRole: WorkspaceRole = resolveWorkspaceRole({
		role: user.role,
		isPrimaryAdmin: user.isPrimaryAdmin,
	});
	// Primary admins and workspace admins always retain manager access to enabled modules.
	if (workspaceRole === "primary_admin" || workspaceRole === "admin") {
		return "manager";
	}

	const forModule = grants.filter((g) => g.moduleId === moduleId);

	// 1. Explicit per-user grant (highest precedence, can elevate or revoke to 'none')
	if (user.id) {
		const userGrant = forModule.find((g) => g.subjectType === "user" && g.subjectId === user.id);
		if (userGrant) return userGrant.level;
	}

	// 2. Group grants (if the user belongs to multiple groups, pick the highest granted level)
	const groupIds = user.groupIds ?? [];
	if (groupIds.length > 0) {
		const groupSet = new Set(groupIds);
		const matchingGroups = forModule.filter((g) => g.subjectType === "group" && groupSet.has(g.subjectId));
		if (matchingGroups.length > 0) {
			return matchingGroups.reduce<ModuleAccessLevel>(
				(best, g) => (LEVEL_RANK[g.level] > LEVEL_RANK[best] ? g.level : best),
				"none",
			);
		}
	}

	// 3. Role grant
	const roleGrant = forModule.find((g) => g.subjectType === "role" && g.subjectId === workspaceRole);
	if (roleGrant) return roleGrant.level;

	// 4. Default: Drive is the default-enabled workspace module for signed-in users;
	// every other newly enabled module defaults to admin-only ('none' for non-admins).
	if (moduleId === "drive") return "write";
	return "none";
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

export async function getUserModuleAccess(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
	moduleId: WorkspaceModuleId,
): Promise<ModuleAccessLevel> {
	const grants = await listModuleAccessGrants(db);
	return resolveModuleAccess(user, moduleId, grants);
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

export async function getUserModuleAccessMap(
	db: AccessDb | undefined,
	user: AccessSubjectUser,
): Promise<Record<WorkspaceModuleId, ModuleAccessLevel>> {
	const grants = await listModuleAccessGrants(db);
	const map = {} as Record<WorkspaceModuleId, ModuleAccessLevel>;
	for (const mod of WORKSPACE_MODULES) {
		map[mod.id] = resolveModuleAccess(user, mod.id, grants);
	}
	return map;
}
