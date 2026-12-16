import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, driveShares } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { getDriveChain, getDriveItem, getDriveRole, toDriveItemDtos, withoutTrashedAncestors } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { canEditDrive, normalizeDriveName, toDriveCrumbs } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { driveTypesCondition, parseDriveCategories } from "../../../system/lib/drive/categories";
import { listDriveAttachments } from "../../../system/lib/drive/attachments";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import type { DriveRole } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { containsLike } from "@mailflare/plugin-sdk/host/db/sql";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

async function getHandler(request: Request) {
	const auth = await authorizeDrive(request);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const url = new URL(request.url);
	const view = url.searchParams.get("view") ?? "my";
	const parentId = url.searchParams.get("parent");
	const query = url.searchParams.get("q")?.trim();
	const types = parseDriveCategories(url.searchParams.get("types"));
	// With a type filter, files must match but folders stay listed so you can still browse into them.
	const typeFilter = types.length ? or(eq(driveItems.kind, "folder"), driveTypesCondition(types))! : undefined;

	const meta = { storageUsed: await getDriveStorageUsed(db, user.id), storageLimit: await getDriveStorageLimit(env) };
	const respond = (items: Awaited<ReturnType<typeof toDriveItemDtos>>, extra: { path?: ReturnType<typeof toDriveCrumbs>; role: DriveRole }) => NextResponse.json({ items, path: extra.path ?? [], role: extra.role, ...meta });

	if (parentId) {
		const folder = await getDriveItem(db, parentId);
		const role = folder?.kind === "folder" ? await getDriveRole(db, user.id, folder) : null;
		if (!folder || !role) return NextResponse.json({ error: "Folder not found" }, { status: 404 });
		const rows = await db.select().from(driveItems).where(and(eq(driveItems.parentId, folder.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter));
		const chain = await getDriveChain(db, folder);
		// For shared folders the breadcrumb starts at the folder the user was given access to.
		const visibleChain = role === "owner" ? chain : await trimToSharedRoot(db, user.id, chain);
		return respond(await toDriveItemDtos(db, rows, user.id, () => role), { path: toDriveCrumbs(visibleChain), role });
	}

	if (view === "attachments") return respond(await listDriveAttachments(db, user, types), { role: "view" });

	if (view === "shared") {
		const rows = await db
			.select({ item: driveItems, role: driveShares.role })
			.from(driveShares)
			.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
			.where(and(eq(driveShares.userId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter, query ? containsLike(driveItems.name, query) : undefined))
			.orderBy(desc(driveShares.createdAt));
		const roles = new Map(rows.map((row) => [row.item.id, row.role as DriveRole]));
		const visible = await withoutTrashedAncestors(db, rows.map((row) => row.item));
		return respond(await toDriveItemDtos(db, visible, user.id, (row) => roles.get(row.id) ?? "view"), { role: "view" });
	}

	if (view === "recent") {
		const rows = await db
			.select()
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter))
			.orderBy(desc(driveItems.updatedAt))
			.limit(100);
		return respond(await toDriveItemDtos(db, await withoutTrashedAncestors(db, rows), user.id), { role: "owner" });
	}

	if (view === "starred") {
		let starredIds: string[] = [];
		try {
			const { results } = await env.DB
				.prepare(`SELECT item_id FROM ep_drive_stars WHERE user_id = ? ORDER BY created_at DESC LIMIT 200`)
				.bind(user.id)
				.all<{ item_id: string }>();
			starredIds = (results ?? []).map((r) => r.item_id);
		} catch {
			starredIds = [];
		}
		if (!starredIds.length) return respond([], { role: "owner" });
		const rows = await db
			.select()
			.from(driveItems)
			.where(and(inArray(driveItems.id, starredIds), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter))
			.orderBy(desc(driveItems.updatedAt));
		const visible = await withoutTrashedAncestors(db, rows);
		const roles = new Map<string, DriveRole>();
		await Promise.all(visible.map(async (row) => {
			const role = await getDriveRole(db, user.id, row);
			if (role) roles.set(row.id, role);
		}));
		return respond(await toDriveItemDtos(db, visible.filter((row) => roles.has(row.id)), user.id, (row) => roles.get(row.id) ?? "view"), { role: "owner" });
	}

	if (view === "trash") {
		const rows = await db.select().from(driveItems).where(and(eq(driveItems.ownerId, user.id), isNotNull(driveItems.trashedAt), typeFilter)).orderBy(desc(driveItems.trashedAt));
		const trashedAttachments = await listDriveAttachments(db, user, types, true);
		const merged = [...await toDriveItemDtos(db, rows, user.id), ...trashedAttachments].sort((a, b) => (b.trashedAt ?? "").localeCompare(a.trashedAt ?? ""));
		return respond(merged, { role: "owner" });
	}

	// My Drive. A type filter, like a search, looks through every folder instead of only the top level.
	if (types.length && !query) {
		const rows = await db.select().from(driveItems).where(and(eq(driveItems.ownerId, user.id), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), driveTypesCondition(types))).orderBy(desc(driveItems.updatedAt)).limit(1000);
		return respond(await toDriveItemDtos(db, await withoutTrashedAncestors(db, rows), user.id), { role: "owner" });
	}
	const conditions = [eq(driveItems.ownerId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)];
	if (query) conditions.push(containsLike(driveItems.name, query));
	else conditions.push(isNull(driveItems.parentId));
	if (typeFilter) conditions.push(typeFilter);
	const rows = await db.select().from(driveItems).where(and(...conditions)).orderBy(desc(driveItems.updatedAt)).limit(query ? 200 : 1000);
	// Hide Shared Drive root folders from My Drive root so they only appear in the Shared Drives section.
	let visibleRows = rows;
	if (!query) {
		try {
			const { results: sharedDrives } = await env.DB.prepare(`SELECT id FROM ep_shared_drives`).all<{ id: string }>();
			const sharedDriveIds = new Set((sharedDrives ?? []).map((d) => d.id));
			if (sharedDriveIds.size > 0) {
				visibleRows = rows.filter((row) => !sharedDriveIds.has(row.id));
			}
		} catch {
			// ep_shared_drives table may not exist yet.
		}
	}
	if (!query) return respond(await toDriveItemDtos(db, visibleRows, user.id), { role: "owner" });
	// Search covers items shared directly with the user too, not only their own Drive.
	const sharedRows = await db
		.select({ item: driveItems, role: driveShares.role })
		.from(driveShares)
		.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
		.where(and(eq(driveShares.userId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), containsLike(driveItems.name, query), typeFilter))
		.orderBy(desc(driveItems.updatedAt))
		.limit(200);
	const ownIds = new Set(visibleRows.map((row) => row.id));
	const sharedRoles = new Map(sharedRows.map((row) => [row.item.id, row.role as DriveRole]));
	const sharedVisible = (await withoutTrashedAncestors(db, sharedRows.map((row) => row.item))).filter((row) => !ownIds.has(row.id));
	const merged = [...visibleRows, ...sharedVisible].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
	return respond(await toDriveItemDtos(db, merged, user.id, (row) => (row.ownerId === user.id ? "owner" : sharedRoles.get(row.id) ?? "view")), { role: "owner" });
}

async function trimToSharedRoot(db: Parameters<typeof getDriveRole>[0], userId: string, chain: Awaited<ReturnType<typeof getDriveChain>>) {
	for (let index = 0; index < chain.length; index += 1) {
		const [share] = await db.select({ id: driveShares.id }).from(driveShares).where(and(eq(driveShares.itemId, chain[index].id), eq(driveShares.userId, userId))).limit(1);
		if (share) return chain.slice(index);
	}
	return chain;
}

/** Creates a folder. */
async function postHandler(request: Request) {
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { db, user } = auth;
	const body = await request.json().catch(() => ({})) as { name?: unknown; parentId?: unknown };
	const name = normalizeDriveName(body.name);
	if (!name) return NextResponse.json({ error: "Enter a folder name" }, { status: 400 });
	let ownerId = user.id;
	let parentId: string | null = null;
	if (typeof body.parentId === "string" && body.parentId) {
		const parent = await getDriveItem(db, body.parentId);
		const role = parent?.kind === "folder" ? await getDriveRole(db, user.id, parent) : null;
		if (!parent || !canEditDrive(role)) return NextResponse.json({ error: "Folder not found" }, { status: 404 });
		parentId = parent.id;
		ownerId = parent.ownerId;
	}
	const now = new Date();
	const row = { id: newId("drv"), ownerId, parentId, kind: "folder" as const, name, r2Key: null, size: 0, contentType: "application/x-directory", uploadId: null, uploadPartSize: null, uploadFingerprint: null, linkToken: null, revision: 0, trashedAt: null, createdAt: now, updatedAt: now };
	await db.insert(driveItems).values(row);
	const [item] = await toDriveItemDtos(db, [row], user.id, () => (ownerId === user.id ? "owner" : "edit"));
	return NextResponse.json({ item });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
