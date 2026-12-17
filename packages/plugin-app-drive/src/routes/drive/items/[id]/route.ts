import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, driveShares } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../../system/lib/drive/auth";
import { deleteDriveItems, getDriveItem, getDriveRole, toDriveItemDtos } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { canEditDrive, normalizeDriveName } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import type { DriveItemParams } from "./types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";

/** Rename, move to trash or restore. */
async function patchHandler(request: Request, { params }: DriveItemParams) {
	const { id } = await params;
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const item = await getDriveItem(db, id);
	if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const body = await request.json().catch(() => ({})) as { name?: unknown; trashed?: unknown };
	const restoring = body.trashed === false && !!item.trashedAt;
	const role = await getDriveRole(db, user.id, item, restoring);
	if (!canEditDrive(role)) return NextResponse.json({ error: "Not found" }, { status: 404 });
	// Editors may move an item to the trash; only the owner can bring it back.
	if (body.trashed === false && role !== "owner") return NextResponse.json({ error: "Only the owner can do that" }, { status: 403 });
	// The root of a share is the owner's to rename/trash: an editor doing so would
	// yank the shared folder from everyone. Descendants stay editable as before.
	if (role !== "owner" && (body.name !== undefined || body.trashed === true)) {
		const [share] = await db.select({ id: driveShares.id }).from(driveShares).where(eq(driveShares.itemId, id)).limit(1);
		if (share) return NextResponse.json({ error: "Only the owner can rename or trash a shared item" }, { status: 403 });
	}
	const patch: Partial<typeof driveItems.$inferInsert> = { updatedAt: new Date() };
	if (body.name !== undefined) {
		const name = normalizeDriveName(body.name);
		if (!name) return NextResponse.json({ error: "Enter a name" }, { status: 400 });
		patch.name = name;
	}
	if (typeof body.trashed === "boolean") patch.trashedAt = body.trashed ? new Date() : null;
	await db.update(driveItems).set(patch).where(eq(driveItems.id, id));
	if (body.trashed === true && !item.trashedAt) {
		await recordAudit(env, { actorUserId: user.id, targetUserId: item.ownerId, action: "drive.item_trashed", metadata: { itemId: item.id, kind: item.kind }, request });
	}
	const [updated] = await toDriveItemDtos(db, [{ ...item, ...patch } as typeof item], user.id, () => role!);
	return NextResponse.json({ item: updated });
}

/** Permanently deletes an item the owner has already moved to the trash. */
async function deleteHandler(request: Request, { params }: DriveItemParams) {
	const { id } = await params;
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const item = await getDriveItem(db, id);
	if (!item || item.ownerId !== user.id) return NextResponse.json({ error: "Not found" }, { status: 404 });
	if (!item.trashedAt) return NextResponse.json({ error: "Move the item to trash first" }, { status: 409 });
	await deleteDriveItems(env, [item]);
	await recordAudit(env, { actorUserId: user.id, action: "drive.item_deleted", metadata: { itemId: item.id, kind: item.kind }, request });
	return NextResponse.json({ ok: true });
}

export const PATCH = appGate("app-drive", patchHandler);
export const DELETE = appGate("app-drive", deleteHandler);
