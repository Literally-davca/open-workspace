import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { deleteSharedDrive } from "@/lib/drive/shared-drives";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageTeamShared) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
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
