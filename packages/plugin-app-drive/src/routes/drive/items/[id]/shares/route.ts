import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveShares, users } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../../../system/lib/drive/auth";
import { getDriveChain, getDriveItem, getDriveRole } from "@mailflare/plugin-sdk/host/lib/drive/access";
import type { DriveItemParams } from "../types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

async function loadOwnedItem(request: Request, params: DriveItemParams["params"], mutation: boolean) {
	const { id } = await params;
	const auth = await authorizeDrive(request, mutation);
	if (auth.error) return { error: auth.error } as const;
	const item = await getDriveItem(auth.db, id);
	if (!item || item.ownerId !== auth.user.id || item.trashedAt) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const;
	return { ...auth, item } as const;
}

async function listShares(db: Parameters<typeof getDriveItem>[0], itemId: string) {
	return db
		.select({ id: driveShares.id, userId: driveShares.userId, name: users.name, email: users.email, role: driveShares.role, avatarKey: users.avatarKey })
		.from(driveShares)
		.innerJoin(users, eq(driveShares.userId, users.id))
		.where(eq(driveShares.itemId, itemId))
		.orderBy(driveShares.createdAt);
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
		.select({ id: driveShares.id, userId: driveShares.userId, name: users.name, email: users.email, role: driveShares.role, avatarKey: users.avatarKey })
		.from(driveShares)
		.innerJoin(users, eq(driveShares.userId, users.id))
		.where(inArray(driveShares.itemId, chain.map((entry) => entry.id)))
		.orderBy(driveShares.createdAt);
	const byUser = new Map<string, (typeof chainShares)[number]>();
	for (const share of chainShares) {
		const existing = byUser.get(share.userId);
		if (!existing || (existing.role !== "edit" && share.role === "edit")) byUser.set(share.userId, share);
	}
	const shares = [...byUser.values()].map(({ avatarKey, ...share }) => ({ ...share, hasAvatar: !!avatarKey }));
	return NextResponse.json({ shares, linkToken: role === "owner" ? item.linkToken : null, role });
}

async function postHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const { db, user, item } = ctx;
	const body = await request.json().catch(() => ({})) as { email?: unknown; role?: unknown };
	const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
	const role = body.role === "edit" ? "edit" : "view";
	if (!email) return NextResponse.json({ error: "Enter an email address" }, { status: 400 });
	const [target] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
	if (!target) return NextResponse.json({ error: "No account uses that email address" }, { status: 404 });
	if (target.id === user.id) return NextResponse.json({ error: "You already own this item" }, { status: 400 });
	await db.insert(driveShares).values({ id: newId("dshr"), itemId: item.id, userId: target.id, role }).onConflictDoUpdate({ target: [driveShares.itemId, driveShares.userId], set: { role } });
	return NextResponse.json({ shares: (await listShares(db, item.id)).map(({ avatarKey, ...share }) => ({ ...share, hasAvatar: !!avatarKey })) });
}

async function deleteHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadOwnedItem(request, params, true);
	if (ctx.error) return ctx.error;
	const shareId = new URL(request.url).searchParams.get("shareId");
	if (!shareId) return NextResponse.json({ error: "Missing share" }, { status: 400 });
	await ctx.db.delete(driveShares).where(and(eq(driveShares.id, shareId), eq(driveShares.itemId, ctx.item.id)));
	return NextResponse.json({ shares: (await listShares(ctx.db, ctx.item.id)).map(({ avatarKey, ...share }) => ({ ...share, hasAvatar: !!avatarKey })) });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
export const DELETE = appGate("app-drive", deleteHandler);
