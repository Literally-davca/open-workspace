import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveShares, users } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../../../system/lib/drive/auth";
import { getDriveChain, getDriveItem, getDriveRole } from "@mailflare/plugin-sdk/host/lib/drive/access";
import type { DriveItemParams } from "../types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";

async function loadOwnedItem(request: Request, params: DriveItemParams["params"], mutation: boolean) {
	const { id } = await params;
	const auth = await authorizeDrive(request, mutation);
	if (auth.error) return { error: auth.error } as const;
	const item = await getDriveItem(auth.db, id);
	if (!item || item.ownerId !== auth.user.id || item.trashedAt) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const;
	return { ...auth, item } as const;
}

async function listShares(db: Parameters<typeof getDriveItem>[0], itemId: string, ownerId?: string) {
	const rows = await db
		.select({ id: driveShares.id, userId: driveShares.userId, name: users.name, email: users.email, role: driveShares.role, avatarKey: users.avatarKey })
		.from(driveShares)
		.innerJoin(users, eq(driveShares.userId, users.id))
		.where(eq(driveShares.itemId, itemId))
		.orderBy(driveShares.createdAt);
	// A shared-drive root carries a share row for its owner too; the owner is
	// listed separately, so showing that row duplicates them in the list.
	return ownerId ? rows.filter((row) => row.userId !== ownerId) : rows;
}

async function getHandler(request: Request, { params }: DriveItemParams) {
	// Anyone who may open the item can see who else has access (the details drawer);
	// changing shares and the public link token stay owner-only.
	const { id } = await params;
	const auth = await authorizeDrive(request, false);
	if (auth.error) return auth.error;
	const item = await getDriveItem(auth.db, id);
	const role = item ? await getDriveRole(auth.db, auth.user.id, item) : null;
	if (!item || !role) return NextResponse.json({ error: "Not found" }, { status: 404 });
	// Shares on an ancestor folder apply to everything beneath it, so list those too (strongest role wins).
	const chain = await getDriveChain(auth.db, item);
	const chainShares = await auth.db
		.select({ id: driveShares.id, itemId: driveShares.itemId, userId: driveShares.userId, name: users.name, email: users.email, role: driveShares.role, avatarKey: users.avatarKey })
		.from(driveShares)
		.innerJoin(users, eq(driveShares.userId, users.id))
		.where(inArray(driveShares.itemId, chain.map((entry) => entry.id)))
		.orderBy(driveShares.createdAt);
	const rank = (r: string) => (r === "edit" ? 3 : r === "comment" ? 2 : 1);
	const byUser = new Map<string, (typeof chainShares)[number] & { inherited: boolean }>();
	for (const share of chainShares) {
		const withInherited = { ...share, inherited: share.itemId !== item.id };
		const existing = byUser.get(share.userId);
		if (!existing || rank(share.role) > rank(existing.role)) byUser.set(share.userId, withInherited);
	}
	const shares = [...byUser.values()].filter((share) => share.userId !== item.ownerId).map(({ avatarKey, itemId: _itemId, ...share }) => ({ ...share, hasAvatar: !!avatarKey }));
	const [owner] = await auth.db
		.select({ name: users.name, email: users.email, avatarKey: users.avatarKey })
		.from(users)
		.where(eq(users.id, item.ownerId))
		.limit(1);
	return NextResponse.json({
		shares,
		owner: owner ? { name: owner.name, email: owner.email, hasAvatar: !!owner.avatarKey } : null,
		linkToken: role === "owner" ? item.linkToken : null,
		role,
	});
}

async function postHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const { db, user, item } = ctx;
	const body = await request.json().catch(() => ({})) as { email?: unknown; role?: unknown };
	const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
	const role = body.role === "edit" ? "edit" : body.role === "comment" ? "comment" : "view";
	if (!email) return NextResponse.json({ error: "Enter an email address" }, { status: 400 });
	const [target] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
	if (!target) return NextResponse.json({ error: "No account uses that email address" }, { status: 404 });
	if (target.id === user.id) return NextResponse.json({ error: "You already own this item" }, { status: 400 });
	await db.insert(driveShares).values({ id: newId("dshr"), itemId: item.id, userId: target.id, role }).onConflictDoUpdate({ target: [driveShares.itemId, driveShares.userId], set: { role } });
	await recordAudit(ctx.env, { actorUserId: user.id, targetUserId: target.id, action: "share.person_added", metadata: { itemId: item.id, role }, request });
	return NextResponse.json({ shares: (await listShares(db, item.id, item.ownerId)).map(({ avatarKey, ...share }) => ({ ...share, hasAvatar: !!avatarKey })) });
}

async function deleteHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const shareId = new URL(request.url).searchParams.get("shareId");
	if (!shareId) return NextResponse.json({ error: "Missing share" }, { status: 400 });
	await ctx.db.delete(driveShares).where(and(eq(driveShares.id, shareId), eq(driveShares.itemId, ctx.item.id)));
	await recordAudit(ctx.env, { actorUserId: ctx.user.id, action: "share.person_removed", metadata: { itemId: ctx.item.id, shareId }, request });
	return NextResponse.json({ shares: (await listShares(ctx.db, ctx.item.id, ctx.item.ownerId)).map(({ avatarKey, ...share }) => ({ ...share, hasAvatar: !!avatarKey })) });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
export const DELETE = appGate("app-drive", deleteHandler);
