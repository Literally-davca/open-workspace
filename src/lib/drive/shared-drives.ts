import { nanoid } from "nanoid";

type DriveDb = Pick<D1Database, "prepare">;

export type SharedDriveRole = "manager" | "editor" | "viewer";

export type SharedDriveMember = {
	userId: string;
	role: SharedDriveRole;
	addedAt: number;
};

export type SharedDrive = {
	id: string;
	name: string;
	description: string | null;
	quotaBytes: number | null;
	createdBy: string;
	createdAt: number;
	members: SharedDriveMember[];
};

export async function ensureSharedDrivesTables(db: DriveDb): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_shared_drives (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				description TEXT,
				quota_bytes BIGINT,
				created_by TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_shared_drive_members (
				drive_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				role TEXT NOT NULL DEFAULT 'editor',
				added_at BIGINT NOT NULL,
				PRIMARY KEY (drive_id, user_id)
			)`,
		)
		.run();
}

export async function createSharedDrive(
	db: DriveDb,
	input: { name: string; description?: string | null; quotaBytes?: number | null; createdBy: string },
): Promise<SharedDrive> {
	await ensureSharedDrivesTables(db);
	// Full nanoid entropy (21 chars); older 16-hex ids keep working, they are opaque strings.
	const id = `shd_${nanoid()}`;
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO ep_shared_drives (id, name, description, quota_bytes, created_by, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.bind(id, input.name.trim(), input.description?.trim() || null, input.quotaBytes ?? null, input.createdBy, now)
		.run();

	await db
		.prepare(
			`INSERT INTO ep_shared_drive_members (drive_id, user_id, role, added_at)
			 VALUES (?, ?, 'manager', ?)`,
		)
		.bind(id, input.createdBy, now)
		.run();

	return {
		id,
		name: input.name.trim(),
		description: input.description?.trim() || null,
		quotaBytes: input.quotaBytes ?? null,
		createdBy: input.createdBy,
		createdAt: now,
		members: [{ userId: input.createdBy, role: "manager", addedAt: now }],
	};
}

export async function listSharedDrivesForUser(db: DriveDb, userId: string, isAdmin: boolean): Promise<SharedDrive[]> {
	await ensureSharedDrivesTables(db);
	const { results: driveRows } = isAdmin
		? await db
				.prepare(`SELECT id, name, description, quota_bytes, created_by, created_at FROM ep_shared_drives ORDER BY name ASC`)
				.all<{ id: string; name: string; description: string | null; quota_bytes: number | null; created_by: string; created_at: number }>()
		: await db
				.prepare(
					`SELECT d.id, d.name, d.description, d.quota_bytes, d.created_by, d.created_at
					 FROM ep_shared_drives d
					 INNER JOIN ep_shared_drive_members m ON m.drive_id = d.id
					 WHERE m.user_id = ?
					 ORDER BY d.name ASC`,
				)
				.bind(userId)
				.all<{ id: string; name: string; description: string | null; quota_bytes: number | null; created_by: string; created_at: number }>();

	const { results: memberRows } = await db
		.prepare(`SELECT drive_id, user_id, role, added_at FROM ep_shared_drive_members`)
		.all<{ drive_id: string; user_id: string; role: SharedDriveRole; added_at: number }>();

	const byDrive = new Map<string, SharedDriveMember[]>();
	for (const m of memberRows ?? []) {
		const list = byDrive.get(m.drive_id) ?? [];
		list.push({ userId: m.user_id, role: m.role, addedAt: Number(m.added_at) });
		byDrive.set(m.drive_id, list);
	}

	return (driveRows ?? []).map((d) => ({
		id: d.id,
		name: d.name,
		description: d.description,
		quotaBytes: d.quota_bytes === null ? null : Number(d.quota_bytes),
		createdBy: d.created_by,
		createdAt: Number(d.created_at),
		members: byDrive.get(d.id) ?? [],
	}));
}

export async function addSharedDriveMember(
	db: DriveDb,
	driveId: string,
	userId: string,
	role: SharedDriveRole = "editor",
): Promise<SharedDriveMember> {
	await ensureSharedDrivesTables(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT user_id FROM ep_shared_drive_members WHERE drive_id = ? AND user_id = ? LIMIT 1`)
		.bind(driveId, userId)
		.first<{ user_id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_shared_drive_members SET role = ?, added_at = ? WHERE drive_id = ? AND user_id = ?`)
			.bind(role, now, driveId, userId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_shared_drive_members (drive_id, user_id, role, added_at) VALUES (?, ?, ?, ?)`)
			.bind(driveId, userId, role, now)
			.run();
	}
	return { userId, role, addedAt: now };
}

export async function removeSharedDriveMember(db: DriveDb, driveId: string, userId: string): Promise<void> {
	await ensureSharedDrivesTables(db);
	await db
		.prepare(`DELETE FROM ep_shared_drive_members WHERE drive_id = ? AND user_id = ?`)
		.bind(driveId, userId)
		.run();
}

export async function deleteSharedDrive(db: DriveDb, driveId: string): Promise<void> {
	await ensureSharedDrivesTables(db);
	await db.prepare(`DELETE FROM ep_shared_drive_members WHERE drive_id = ?`).bind(driveId).run();
	await db.prepare(`DELETE FROM ep_shared_drives WHERE id = ?`).bind(driveId).run();
}

/** One shared drive with its members, or null when no such drive exists. */
export async function getSharedDrive(db: DriveDb, driveId: string): Promise<SharedDrive | null> {
	await ensureSharedDrivesTables(db);
	const row = await db
		.prepare(`SELECT id, name, description, quota_bytes, created_by, created_at FROM ep_shared_drives WHERE id = ? LIMIT 1`)
		.bind(driveId)
		.first<{ id: string; name: string; description: string | null; quota_bytes: number | null; created_by: string; created_at: number }>();
	if (!row) return null;
	const { results: memberRows } = await db
		.prepare(`SELECT user_id, role, added_at FROM ep_shared_drive_members WHERE drive_id = ?`)
		.bind(driveId)
		.all<{ user_id: string; role: SharedDriveRole; added_at: number }>();
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		quotaBytes: row.quota_bytes === null ? null : Number(row.quota_bytes),
		createdBy: row.created_by,
		createdAt: Number(row.created_at),
		members: (memberRows ?? []).map((m) => ({ userId: m.user_id, role: m.role, addedAt: Number(m.added_at) })),
	};
}

/**
 * Who may administer one specific shared drive: a member with the manager role on
 * that drive, or the primary admin. A workspace-wide manager/admin role alone is
 * not enough — that was the IDOR.
 */
export function canManageSharedDrive(drive: SharedDrive, userId: string, isPrimaryAdmin: boolean): boolean {
	if (isPrimaryAdmin) return true;
	return drive.members.some((m) => m.userId === userId && m.role === "manager");
}

/** The caller's role on one shared drive, or null when they are not a member. */
export function sharedDriveRoleFor(drive: SharedDrive, userId: string): SharedDriveRole | null {
	return drive.members.find((m) => m.userId === userId)?.role ?? null;
}

export type SharedDriveVersionPermissions = {
	/** List, preview, diff and download versions. */
	canRead: boolean;
	/** Restore, snapshot, name and keep-forever a version. */
	canEdit: boolean;
	/** Delete a version from the history. */
	canDelete: boolean;
};

/**
 * Version-history permissions by shared-drive role, mirroring personal Drive:
 * a viewer only reads history, an editor also restores/labels versions, and
 * deleting history is reserved to the drive manager (the personal-Drive
 * equivalent of the file owner, since shared files are owned by the creator).
 */
export function sharedDriveVersionPermissions(role: SharedDriveRole | null): SharedDriveVersionPermissions {
	return {
		canRead: role !== null,
		canEdit: role === "editor" || role === "manager",
		canDelete: role === "manager",
	};
}

/** Who may download a whole-drive backup: anyone who may read the whole drive. */
export function canExportSharedDrive(drive: SharedDrive, userId: string, isPrimaryAdmin: boolean): boolean {
	return isPrimaryAdmin || sharedDriveRoleFor(drive, userId) !== null;
}

/** Who may restore a backup into an existing drive: its manager (or primary admin). */
export function canImportIntoSharedDrive(drive: SharedDrive, userId: string, isPrimaryAdmin: boolean): boolean {
	return canManageSharedDrive(drive, userId, isPrimaryAdmin);
}

/**
 * The shared drive an item belongs to, given its ancestor chain (root first,
 * as `getDriveChain` returns). A shared drive's root folder carries the drive
 * id, so only the chain root can match; a personal folder that merely shares
 * the name never does. Returns null for personal-Drive items.
 */
export async function getSharedDriveForChain(db: DriveDb, chainIds: string[]): Promise<SharedDrive | null> {
	const rootId = chainIds[0];
	if (!rootId || !rootId.startsWith("shd_")) return null;
	return getSharedDrive(db, rootId).catch(() => null);
}
