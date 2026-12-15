import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { canManageSharedDrive, deleteSharedDrive, getSharedDrive } from "@/lib/drive/shared-drives";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const { id } = await params;
	// The id must be a real shared drive and the caller its manager (or primary admin);
	// otherwise this would delete an arbitrary Drive item by id.
	const drive = await getSharedDrive(env.DB, id);
	if (!drive || !canManageSharedDrive(drive, user.id, resolveWorkspaceRole(user) === "primary_admin")) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}
	await deleteSharedDrive(env.DB, id);
	try {
		const db = getDb(env);
		await db.delete(driveShares).where(eq(driveShares.itemId, id));
		await db.delete(driveItems).where(eq(driveItems.id, id));
	} catch {
		// Non-fatal.
	}
	return NextResponse.json({ ok: true });
}
