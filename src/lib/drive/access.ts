import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems, driveShareLinkAttempts, driveShareLinks, driveShares, driveUploadParts, users } from "@/db/schema";
import { DRIVE_MAX_DEPTH, driveObjectKey } from "./utils";
import type { DriveItemDto, DriveListRow, DriveRole, DriveRow } from "./types";
import { deleteUnreferencedObjects } from "@/lib/drive/shared-objects";
import { purgeRagItems } from "@/lib/rag/store";
import { purgeDriveTextItems } from "@/lib/drive-search/store";
import { VaultHoldError, heldItemIds } from "@/lib/vault/holds";

type Db = ReturnType<typeof getDb>;

/** Column selection matching `DriveListRow`, for listing queries. */
export const driveListColumns = {
	id: driveItems.id,
	kind: driveItems.kind,
	name: driveItems.name,
	size: driveItems.size,
	contentType: driveItems.contentType,
	parentId: driveItems.parentId,
	ownerId: driveItems.ownerId,
	linkToken: driveItems.linkToken,
	trashedAt: driveItems.trashedAt,
	createdAt: driveItems.createdAt,
	updatedAt: driveItems.updatedAt,
};

// D1 binds at most 100 parameters per statement; 50 leaves room for the other conditions.
const ID_CHUNK = 50;

function chunks<T>(values: T[], size = ID_CHUNK): T[][] {
	const out: T[][] = [];
	for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
	return out;
}

type Ancestor = { parentId: string | null; trashedAt: Date | null };

/**
 * Every ancestor of the given parent ids, fetched level by level with batched `IN` queries
 * (one query per depth level and chunk) instead of one query per folder. Only the columns
 * chain walks need are selected. Missing parents simply end a chain.
 */
async function fetchAncestors(db: Db, parentIds: (string | null)[]): Promise<Map<string, Ancestor>> {
	const ancestors = new Map<string, Ancestor>();
	let frontier = [...new Set(parentIds.filter((id): id is string => !!id))];
	for (let depth = 0; frontier.length && depth < DRIVE_MAX_DEPTH; depth += 1) {
		const next: string[] = [];
		for (const slice of chunks(frontier)) {
			const rows = await db
				.select({ id: driveItems.id, parentId: driveItems.parentId, trashedAt: driveItems.trashedAt })
				.from(driveItems)
				.where(inArray(driveItems.id, slice));
			for (const row of rows) {
				ancestors.set(row.id, { parentId: row.parentId, trashedAt: row.trashedAt });
				if (row.parentId && !ancestors.has(row.parentId)) next.push(row.parentId);
			}
		}
		frontier = [...new Set(next)].filter((id) => !ancestors.has(id));
	}
	return ancestors;
}

/** Ids on the chain from `parentId` up to the root, using a prefetched ancestor map. */
function chainIds(ancestors: Map<string, Ancestor>, parentId: string | null): string[] {
	const ids: string[] = [];
	let current = parentId;
	while (current && ids.length < DRIVE_MAX_DEPTH && !ids.includes(current)) {
		ids.push(current);
		current = ancestors.get(current)?.parentId ?? null;
	}
	return ids;
}

export async function getDriveItem(db: Db, id: string): Promise<DriveRow | null> {
	const [item] = await db.select().from(driveItems).where(eq(driveItems.id, id)).limit(1);
	return item ?? null;
}

/** Ancestors from the root down to (and including) the item. Stops early at a missing parent. */
export async function getDriveChain(db: Db, item: DriveRow): Promise<DriveRow[]> {
	const chain: DriveRow[] = [item];
	let current = item;
	while (current.parentId && chain.length < DRIVE_MAX_DEPTH) {
		const parent = await getDriveItem(db, current.parentId);
		if (!parent) break;
		chain.unshift(parent);
		current = parent;
	}
	return chain;
}

/**
 * Effective role for a user. Shares on any ancestor apply to everything beneath it. A trashed item or
 * trashed ancestor is invisible unless `allowTrashed` (used by the owner's Trash view).
 */
export async function getDriveRole(db: Db, userId: string, item: DriveRow, allowTrashed = false): Promise<DriveRole | null> {
	// Ancestors via the column-light batched fetch (id/parent/trashed only)
	// instead of full-row chain walks: this runs on every editor open,
	// version poll and share check.
	const ancestors = await fetchAncestors(db, [item.parentId]);
	const chain = chainIds(ancestors, item.parentId);
	if (!allowTrashed && (item.trashedAt || chain.some((id) => ancestors.get(id)?.trashedAt))) return null;
	if (item.ownerId === userId) return "owner";
	const shares = await db.select({ role: driveShares.role }).from(driveShares).where(and(eq(driveShares.userId, userId), inArray(driveShares.itemId, [item.id, ...chain])));
	if (shares.some((share) => share.role === "edit")) return "edit";
	if (shares.some((share) => share.role === "comment")) return "comment";
	return shares.length ? "view" : null;
}

/**
 * `getDriveRole` for a whole listing at once: ancestor chains are fetched level-batched and
 * the shares for every chain in chunked `IN` queries, so a page of items costs a handful of
 * queries instead of a chain walk plus a shares query per item. Items the user may not open
 * (no share, or the item/an ancestor is trashed) are absent from the result.
 */
export async function getDriveRoles(db: Db, userId: string, rows: DriveListRow[]): Promise<Map<string, DriveRole>> {
	const roles = new Map<string, DriveRole>();
	if (!rows.length) return roles;
	const ancestors = await fetchAncestors(db, rows.map((row) => row.parentId));
	const chains = new Map<string, string[]>();
	const shareCandidateIds = new Set<string>();
	for (const row of rows) {
		if (row.trashedAt) continue;
		const chain = chainIds(ancestors, row.parentId);
		if (chain.some((id) => ancestors.get(id)?.trashedAt)) continue;
		chains.set(row.id, chain);
		if (row.ownerId === userId) roles.set(row.id, "owner");
		else for (const id of [row.id, ...chain]) shareCandidateIds.add(id);
	}
	if (!shareCandidateIds.size) return roles;
	const shareRoleByItem = new Map<string, DriveRole>();
	for (const slice of chunks([...shareCandidateIds])) {
		const shares = await db
			.select({ itemId: driveShares.itemId, role: driveShares.role })
			.from(driveShares)
			.where(and(eq(driveShares.userId, userId), inArray(driveShares.itemId, slice)));
		for (const share of shares) shareRoleByItem.set(share.itemId, share.role);
	}
	const rank: Record<string, number> = { view: 1, comment: 2, edit: 3 };
	for (const row of rows) {
		if (roles.has(row.id) || !chains.has(row.id)) continue;
		let best: DriveRole | null = null;
		for (const id of [row.id, ...chains.get(row.id)!]) {
			const role = shareRoleByItem.get(id);
			if (role && (!best || rank[role] > rank[best])) best = role;
		}
		if (best) roles.set(row.id, best);
	}
	return roles;
}

/** Resolves a public link token to its root item, optionally narrowed to a descendant file. */
export async function getPublicDriveItem(db: Db, token: string, itemId?: string | null): Promise<{ root: DriveRow; item: DriveRow } | null> {
	const [root] = await db.select().from(driveItems).where(eq(driveItems.linkToken, token)).limit(1);
	if (!root || root.trashedAt) return null;
	// A hidden Drive turns its shared links off too, so a blocked owner cannot use them either.
	const [owner] = await db.select({ driveEnabled: users.driveEnabled, disabled: users.disabled, deletedAt: users.deletedAt }).from(users).where(eq(users.id, root.ownerId)).limit(1);
	if (owner && (!owner.driveEnabled || owner.disabled || owner.deletedAt)) return null;
	if (!itemId || itemId === root.id) {
		// Only the trashed folder itself is marked, so the ancestors are checked too.
		return (await getDriveChain(db, root)).some((entry) => entry.trashedAt) ? null : { root, item: root };
	}
	const item = await getDriveItem(db, itemId);
	if (!item) return null;
	const chain = await getDriveChain(db, item);
	if (chain.some((entry) => entry.trashedAt) || !chain.some((entry) => entry.id === root.id)) return null;
	return { root, item };
}

export async function toDriveItemDtos(db: Db, rows: DriveListRow[], userId: string, roleFor?: (row: DriveListRow) => DriveRole): Promise<DriveItemDto[]> {
	if (!rows.length) return [];
	const ownerIds = [...new Set(rows.map((row) => row.ownerId))];
	// Chunked like the share lookups below: a Shared listing can name more owners than D1 binds.
	const owners = (await Promise.all(chunks(ownerIds).map((slice) =>
		db.select({ id: users.id, name: users.name, email: users.email, avatarKey: users.avatarKey }).from(users).where(inArray(users.id, slice)),
	))).flat();
	const ownerNames = new Map(owners.map((owner) => [owner.id, owner.name || owner.email]));
	const ownerAvatars = new Map(owners.map((owner) => [owner.id, !!owner.avatarKey]));
	const sharedIds = new Set<string>();
	await Promise.all(chunks(rows.map((row) => row.id)).map(async (slice) => {
		const [shares, links] = await Promise.all([
			db.select({ itemId: driveShares.itemId }).from(driveShares).where(inArray(driveShares.itemId, slice)),
			db.select({
				itemId: driveShareLinks.itemId,
				revokedAt: driveShareLinks.revokedAt,
				expiresAt: driveShareLinks.expiresAt,
				maxViews: driveShareLinks.maxViews,
				viewCount: driveShareLinks.viewCount,
				maxDownloads: driveShareLinks.maxDownloads,
				downloadCount: driveShareLinks.downloadCount,
			}).from(driveShareLinks).where(inArray(driveShareLinks.itemId, slice)).catch(() => []),
		]);
		for (const share of shares) sharedIds.add(share.itemId);
		// Only a live link marks the item shared: a revoked, expired or
		// exhausted link must not keep the share icon in the listing.
		const now = Date.now();
		for (const link of links) {
			const live = !link.revokedAt
				&& !(link.expiresAt && link.expiresAt.getTime() <= now)
				&& !(link.maxViews !== null && link.viewCount >= link.maxViews)
				&& !(link.maxDownloads !== null && link.downloadCount >= link.maxDownloads);
			if (live) sharedIds.add(link.itemId);
		}
	}));
	return rows.map((row) => ({
		id: row.id,
		kind: row.kind,
		name: row.name,
		size: row.size,
		contentType: row.contentType,
		parentId: row.parentId,
		ownerId: row.ownerId,
		ownerName: ownerNames.get(row.ownerId) ?? "",
		ownerHasAvatar: ownerAvatars.get(row.ownerId) ?? false,
		role: roleFor ? roleFor(row) : row.ownerId === userId ? "owner" : "view",
		shared: sharedIds.has(row.id) || !!row.linkToken,
		linkToken: row.ownerId === userId ? row.linkToken : null,
		trashedAt: row.trashedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	}));
}

/** Every descendant of the given folders (breadth first), without the roots themselves. */
export async function collectDriveDescendants(db: Db, rootIds: string[]): Promise<DriveRow[]> {
	const found: DriveRow[] = [];
	let level = rootIds;
	for (let depth = 0; level.length && depth < DRIVE_MAX_DEPTH; depth += 1) {
		const next: DriveRow[] = [];
		for (let index = 0; index < level.length; index += 50) {
			next.push(...await db.select().from(driveItems).where(inArray(driveItems.parentId, level.slice(index, index + 50))));
		}
		found.push(...next);
		level = next.filter((row) => row.kind === "folder").map((row) => row.id);
	}
	return found;
}

/**
 * Permanently removes items, their descendants and the stored objects.
 *
 * OpenVault legal holds win over every caller (trash emptying, retention,
 * account cleanup): held items — and their ancestors inside the deletion
 * set, so a held file never loses its folder chain — are kept, the rest
 * is deleted, and a VaultHoldError is thrown so the refusal is loud
 * rather than silent. A single held item therefore deletes nothing.
 */
export async function deleteDriveItems(env: CloudflareEnv, roots: DriveRow[]): Promise<void> {
	const db = getDb(env);
	const descendants = await collectDriveDescendants(db, roots.filter((row) => row.kind === "folder").map((row) => row.id));
	const everything = [...roots, ...descendants];
	const held = await heldItemIds(env.DB, "drive", everything);
	let all = everything;
	if (held.size) {
		const byId = new Map(everything.map((row) => [row.id, row]));
		const keep = new Set<string>(held);
		for (const id of held) {
			let parentId = byId.get(id)?.parentId ?? null;
			while (parentId && byId.has(parentId) && !keep.has(parentId)) {
				keep.add(parentId);
				parentId = byId.get(parentId)?.parentId ?? null;
			}
		}
		all = everything.filter((row) => !keep.has(row.id));
	}
	if (!all.length) {
		if (held.size) throw new VaultHoldError("drive", [...held]);
		return;
	}
	const keys = all.filter((row) => row.kind === "file").map((row) => row.r2Key ?? driveObjectKey(row.ownerId, row.id));
	const ids = all.map((row) => row.id);
	// A file saved from an email shares that attachment's object, which must outlive the Drive item.
	await deleteUnreferencedObjects(env, db, keys, { driveItemIds: ids });
	// Indexed document chunks (RAG) die with the file, for every user who opted it in.
	await purgeRagItems(env.DB, ids);
	// Full-text content index rows die with the file too.
	await purgeDriveTextItems(env.DB, ids);
	// Version history, stars and labels die with the item too; version blobs are
	// content-addressed, so only blobs no surviving version references are deleted.
	try {
		const versionKeys = new Set<string>();
		for (let index = 0; index < ids.length; index += 50) {
			const slice = ids.slice(index, index + 50);
			const placeholders = slice.map(() => "?").join(", ");
			const { results } = await env.DB
				.prepare(`SELECT object_key FROM ep_drive_versions WHERE item_id IN (${placeholders})`)
				.bind(...slice)
				.all<{ object_key: string }>()
				.catch(() => ({ results: [] as { object_key: string }[] }));
			for (const row of results ?? []) versionKeys.add(row.object_key);
			await env.DB.prepare(`DELETE FROM ep_drive_versions WHERE item_id IN (${placeholders})`).bind(...slice).run().catch(() => undefined);
			await env.DB.prepare(`DELETE FROM ep_drive_stars WHERE item_id IN (${placeholders})`).bind(...slice).run().catch(() => undefined);
			await env.DB.prepare(`DELETE FROM ep_drive_label_items WHERE item_id IN (${placeholders})`).bind(...slice).run().catch(() => undefined);
		}
		for (const key of versionKeys) {
			const stillUsed = await env.DB
				.prepare("SELECT id FROM ep_drive_versions WHERE object_key = ? LIMIT 1")
				.bind(key)
				.first<{ id?: string }>()
				.catch(() => null);
			if (!stillUsed?.id) await env.BUCKET.delete(key).catch(() => undefined);
		}
	} catch {
		// Cleanup must not block the deletion itself.
	}
	for (let index = 0; index < ids.length; index += 50) {
		const slice = ids.slice(index, index + 50);
		await db.delete(driveShares).where(inArray(driveShares.itemId, slice));
		// Share links die with the item even where foreign keys are not enforced.
		const linkRows = await db.select({ id: driveShareLinks.id }).from(driveShareLinks).where(inArray(driveShareLinks.itemId, slice)).catch(() => []);
		if (linkRows.length) await db.delete(driveShareLinkAttempts).where(inArray(driveShareLinkAttempts.linkId, linkRows.map((row) => row.id))).catch(() => {});
		await db.delete(driveShareLinks).where(inArray(driveShareLinks.itemId, slice)).catch(() => {});
		await db.delete(driveUploadParts).where(inArray(driveUploadParts.itemId, slice));
		await db.delete(driveItems).where(inArray(driveItems.id, slice));
	}
	if (held.size) throw new VaultHoldError("drive", [...held]);
}

/** Drops rows that sit under a trashed folder; only the folder itself carries `trashedAt`. Ancestors are fetched level-batched, not one query per folder. */
export async function withoutTrashedAncestors<T extends { parentId: string | null }>(db: Db, rows: T[]): Promise<T[]> {
	if (!rows.length) return rows;
	const ancestors = await fetchAncestors(db, rows.map((row) => row.parentId));
	const hiddenByFolder = new Map<string, boolean>();
	const isHidden = (folderId: string | null): boolean => {
		if (!folderId) return false;
		const known = hiddenByFolder.get(folderId);
		if (known !== undefined) return known;
		const hidden = chainIds(ancestors, folderId).some((id) => ancestors.get(id)?.trashedAt);
		hiddenByFolder.set(folderId, hidden);
		return hidden;
	};
	return rows.filter((row) => !isHidden(row.parentId));
}
