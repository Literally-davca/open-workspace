import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, driveShares } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { driveListColumns, getDriveChain, getDriveItem, getDriveRole, getDriveRoles, toDriveItemDtos, withoutTrashedAncestors } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { canEditDrive, normalizeDriveName, toDriveCrumbs } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { driveTypesCondition, parseDriveCategories } from "../../../system/lib/drive/categories";
import { listDriveAttachments } from "../../../system/lib/drive/attachments";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import type { DriveRole } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { containsLike } from "@mailflare/plugin-sdk/host/db/sql";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { driveLabelsForItems } from "@mailflare/plugin-sdk/host/lib/drive/labels";
import { searchDriveContent } from "@mailflare/plugin-sdk/host/lib/drive-search/service";

/**
 * Listing pagination: `?limit=` (1–1000) and `?offset=` bound every view, so no listing can
 * return an unbounded payload. Defaults preserve the historical per-view caps. The response
 * carries `limit`, `offset` and `hasMore` (probed by fetching one row past the page).
 * Rows hidden only after fetching (trashed ancestors, Shared Drive roots) can make a page
 * shorter than `limit` even when `hasMore` is true.
 */
const MAX_LIMIT = 1000;
function pageParams(url: URL, defaultLimit: number) {
	const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
	const rawOffset = Number.parseInt(url.searchParams.get("offset") ?? "", 10);
	const limit = Number.isFinite(rawLimit) ? Math.min(MAX_LIMIT, Math.max(1, rawLimit)) : defaultLimit;
	const offset = Number.isFinite(rawOffset) ? Math.min(100_000, Math.max(0, rawOffset)) : 0;
	return { limit, offset, fetch: limit + 1 };
}
/** Slices a merged in-memory list (already fetched with the page cap) and reports `hasMore`. */
function pageSlice<T>(rows: T[], page: { limit: number; offset: number }) {
	return { rows: rows.slice(page.offset, page.offset + page.limit), hasMore: rows.length > page.offset + page.limit };
}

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

	const [storageUsed, storageLimit] = await Promise.all([getDriveStorageUsed(db, user.id), getDriveStorageLimit(env)]);
	const meta = { storageUsed, storageLimit };
	const respond = async (
		items: Awaited<ReturnType<typeof toDriveItemDtos>>,
		extra: { path?: ReturnType<typeof toDriveCrumbs>; role: DriveRole; limit: number; offset: number; hasMore: boolean; sharedDrive?: { id: string; name: string } | null },
	) => {
		// The signed-in user's own labels ride along on every listing.
		const labels = await driveLabelsForItems(env.DB, user.id, items.map((item) => item.id));
		if (labels.size) for (const item of items) item.labels = labels.get(item.id) ?? [];
		return NextResponse.json({ items, path: extra.path ?? [], role: extra.role, sharedDrive: extra.sharedDrive ?? null, limit: extra.limit, offset: extra.offset, hasMore: extra.hasMore, ...meta });
	};

	if (parentId) {
		const page = pageParams(url, MAX_LIMIT);
		const folder = await getDriveItem(db, parentId);
		const role = folder?.kind === "folder" ? await getDriveRole(db, user.id, folder) : null;
		if (!folder || !role) return NextResponse.json({ error: "Folder not found" }, { status: 404 });
		const rows = await db
			.select(driveListColumns)
			.from(driveItems)
			.where(and(eq(driveItems.parentId, folder.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter))
			.orderBy(desc(driveItems.updatedAt))
			.limit(page.fetch)
			.offset(page.offset);
		const chain = await getDriveChain(db, folder);
		// For shared folders the breadcrumb starts at the folder the user was given access to.
		const visibleChain = role === "owner" ? chain : await trimToSharedRoot(db, user.id, chain);
		// Inside a shared drive the breadcrumb root is "Shared drives", not
		// My Drive / Shared with me. Only when the drive root itself is the
		// first visible crumb (a subfolder shared on its own stays anonymous).
		let sharedDrive: { id: string; name: string } | null = null;
		if (visibleChain.length) {
			try {
				const { results } = await env.DB
					.prepare(`SELECT id, name FROM ep_shared_drives WHERE id = ? LIMIT 1`)
					.bind(visibleChain[0]!.id)
					.all<{ id: string; name: string }>();
				if (results?.[0]) sharedDrive = results[0];
			} catch {
				// ep_shared_drives table may not exist yet.
			}
		}
		return respond(await toDriveItemDtos(db, rows.slice(0, page.limit), user.id, () => role), { path: toDriveCrumbs(visibleChain), role, sharedDrive, ...page, hasMore: rows.length > page.limit });
	}

	if (view === "attachments") {
		const page = pageParams(url, 500);
		const all = await listDriveAttachments(db, user, types);
		const { rows, hasMore } = pageSlice(all, page);
		return respond(rows, { role: "view", ...page, hasMore });
	}

	if (view === "shared") {
		const page = pageParams(url, MAX_LIMIT);
		const rows = await db
			.select({ item: driveListColumns, role: driveShares.role })
			.from(driveShares)
			.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
			.where(and(eq(driveShares.userId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter, query ? containsLike(driveItems.name, query) : undefined))
			.orderBy(desc(driveShares.createdAt))
			.limit(page.fetch)
			.offset(page.offset);
		const roles = new Map(rows.map((row) => [row.item.id, row.role as DriveRole]));
		const visible = await withoutTrashedAncestors(db, rows.map((row) => row.item));
		return respond(await toDriveItemDtos(db, visible.slice(0, page.limit), user.id, (row) => roles.get(row.id) ?? "view"), { role: "view", ...page, hasMore: rows.length > page.limit });
	}

	if (view === "recent") {
		const page = pageParams(url, 100);
		const rows = await db
			.select(driveListColumns)
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter))
			.orderBy(desc(driveItems.updatedAt))
			.limit(page.fetch)
			.offset(page.offset);
		const visible = await withoutTrashedAncestors(db, rows);
		return respond(await toDriveItemDtos(db, visible.slice(0, page.limit), user.id), { role: "owner", ...page, hasMore: rows.length > page.limit });
	}

	if (view === "starred") {
		const page = pageParams(url, 200);
		let starredIds: string[] = [];
		try {
			const { results } = await env.DB
				.prepare(`SELECT item_id FROM ep_drive_stars WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`)
				.bind(user.id, page.fetch, page.offset)
				.all<{ item_id: string }>();
			starredIds = (results ?? []).map((r) => r.item_id);
		} catch {
			starredIds = [];
		}
		if (!starredIds.length) return respond([], { role: "owner", ...page, hasMore: false });
		const rows = await db
			.select(driveListColumns)
			.from(driveItems)
			.where(and(inArray(driveItems.id, starredIds), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter))
			.orderBy(desc(driveItems.updatedAt));
		const visible = await withoutTrashedAncestors(db, rows);
		// One batched role resolution for the page, not a chain walk per starred item.
		const roles = await getDriveRoles(db, user.id, visible);
		const allowed = visible.filter((row) => roles.has(row.id)).slice(0, page.limit);
		return respond(await toDriveItemDtos(db, allowed, user.id, (row) => roles.get(row.id) ?? "view"), { role: "owner", ...page, hasMore: starredIds.length > page.limit });
	}

	if (view === "trash") {
		const page = pageParams(url, MAX_LIMIT);
		const fetchCap = page.offset + page.fetch;
		const rows = await db
			.select(driveListColumns)
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), isNotNull(driveItems.trashedAt), typeFilter))
			.orderBy(desc(driveItems.trashedAt))
			.limit(fetchCap);
		const trashedAttachments = await listDriveAttachments(db, user, types, true);
		const merged = [...await toDriveItemDtos(db, rows, user.id), ...trashedAttachments].sort((a, b) => (b.trashedAt ?? "").localeCompare(a.trashedAt ?? ""));
		const { rows: pageRows, hasMore } = pageSlice(merged, page);
		return respond(pageRows, { role: "owner", ...page, hasMore: hasMore || rows.length >= fetchCap });
	}

	// My Drive. A type filter, like a search, looks through every folder instead of only the top level.
	if (types.length && !query) {
		const page = pageParams(url, MAX_LIMIT);
		const rows = await db
			.select(driveListColumns)
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), driveTypesCondition(types)))
			.orderBy(desc(driveItems.updatedAt))
			.limit(page.fetch)
			.offset(page.offset);
		const visible = await withoutTrashedAncestors(db, rows);
		return respond(await toDriveItemDtos(db, visible.slice(0, page.limit), user.id), { role: "owner", ...page, hasMore: rows.length > page.limit });
	}
	const page = pageParams(url, query ? 200 : MAX_LIMIT);
	const fetchCap = query ? page.offset + page.fetch : page.fetch;
	const conditions = [eq(driveItems.ownerId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)];
	if (query) conditions.push(containsLike(driveItems.name, query));
	else conditions.push(isNull(driveItems.parentId));
	if (typeFilter) conditions.push(typeFilter);
	const rowsQuery = db.select(driveListColumns).from(driveItems).where(and(...conditions)).orderBy(desc(driveItems.updatedAt)).limit(fetchCap);
	const rows = query ? await rowsQuery : await rowsQuery.offset(page.offset);
	// Hide Shared Drive root folders from My Drive root so they only appear in the Shared Drives section.
	// Only the ids on this page are checked, not the whole ep_shared_drives table.
	let visibleRows = rows;
	if (!query && rows.length) {
		try {
			const sharedDriveIds = new Set<string>();
			const slices: string[][] = [];
			for (let index = 0; index < rows.length; index += 50) {
				slices.push(rows.slice(index, index + 50).map((row) => row.id));
			}
			const chunkResults = await Promise.all(
				slices.map((slice) =>
					env.DB
						.prepare(`SELECT id FROM ep_shared_drives WHERE id IN (${slice.map(() => "?").join(", ")})`)
						.bind(...slice)
						.all<{ id: string }>(),
				),
			);
			for (const { results } of chunkResults) {
				for (const drive of results ?? []) sharedDriveIds.add(drive.id);
			}
			if (sharedDriveIds.size > 0) visibleRows = rows.filter((row) => !sharedDriveIds.has(row.id));
		} catch {
			// ep_shared_drives table may not exist yet.
		}
	}
	if (!query) {
		return respond(await toDriveItemDtos(db, visibleRows.slice(0, page.limit), user.id), { role: "owner", ...page, hasMore: rows.length > page.limit });
	}
	// Search covers items shared directly with the user too, not only their own Drive.
	const sharedRows = await db
		.select({ item: driveListColumns, role: driveShares.role })
		.from(driveShares)
		.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
		.where(and(eq(driveShares.userId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), containsLike(driveItems.name, query), typeFilter))
		.orderBy(desc(driveItems.updatedAt))
		.limit(fetchCap);
	const ownIds = new Set(visibleRows.map((row) => row.id));
	const sharedRoles = new Map(sharedRows.map((row) => [row.item.id, row.role as DriveRole]));
	const sharedVisible = (await withoutTrashedAncestors(db, sharedRows.map((row) => row.item))).filter((row) => !ownIds.has(row.id));
	// Full-text: files whose content matches join the name matches, with a
	// snippet. searchDriveContent re-checks the Drive role and version of
	// every hit, so shared files are covered without leaking unshared ones.
	const contentHits = query.length >= 2 ? await searchDriveContent(env, user, query, 50).catch(() => []) : [];
	const snippets = new Map(contentHits.map((hit) => [hit.itemId, hit.snippet]));
	const knownIds = new Set([...visibleRows, ...sharedVisible].map((row) => row.id));
	const extraIds = contentHits.map((hit) => hit.itemId).filter((id) => !knownIds.has(id));
	let extraRows: typeof visibleRows = [];
	if (extraIds.length) {
		const fetched = await db.select(driveListColumns).from(driveItems)
			.where(and(inArray(driveItems.id, extraIds.slice(0, 50)), isNull(driveItems.trashedAt), isNull(driveItems.uploadId), typeFilter));
		extraRows = await withoutTrashedAncestors(db, fetched);
		const extraRoles = await getDriveRoles(db, user.id, extraRows);
		for (const [id, role] of extraRoles) if (!sharedRoles.has(id)) sharedRoles.set(id, role);
		extraRows = extraRows.filter((row) => extraRoles.has(row.id));
	}
	const merged = [...visibleRows, ...sharedVisible, ...extraRows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
	const { rows: pageRows, hasMore } = pageSlice(merged, page);
	const dtos = await toDriveItemDtos(db, pageRows, user.id, (row) => (row.ownerId === user.id ? "owner" : sharedRoles.get(row.id) ?? "view"));
	for (const dto of dtos) {
		const snippet = snippets.get(dto.id);
		if (snippet) dto.contentSnippet = snippet;
	}
	return respond(dtos, { role: "owner", ...page, hasMore: hasMore || rows.length >= fetchCap || sharedRows.length >= fetchCap });
}

async function trimToSharedRoot(db: Parameters<typeof getDriveRole>[0], userId: string, chain: Awaited<ReturnType<typeof getDriveChain>>) {
	if (!chain.length) return chain;
	const shares = await db
		.select({ itemId: driveShares.itemId })
		.from(driveShares)
		.where(and(eq(driveShares.userId, userId), inArray(driveShares.itemId, chain.map((entry) => entry.id))));
	const sharedIds = new Set(shares.map((share) => share.itemId));
	const index = chain.findIndex((entry) => sharedIds.has(entry.id));
	return index >= 0 ? chain.slice(index) : chain;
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
