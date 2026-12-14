import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveShares, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { addSharedDriveMember, removeSharedDriveMember } from "@/lib/drive/shared-drives";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

type Params = { params: Promise<{ id: string }> };

const memberSchema = z.object({
	userId: z.string().trim().min(1).max(160),
	role: z.enum(["manager", "editor", "viewer"]).default("editor"),
});

async function requireManager(env: CloudflareEnv, request: Request): Promise<NextResponse | null> {
	try {
		const user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageTeamShared) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
		return null;
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const denied = await requireManager(env, request);
	if (denied) return denied;

	const { id } = await params;
	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = memberSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid member payload" }, { status: 400 });
	}

	const db = getDb(env);
	let targetUserId = parsed.data.userId;
	if (targetUserId.includes("@")) {
		const [matched] = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, targetUserId.toLowerCase()))
			.limit(1);
		if (!matched) {
			return NextResponse.json({ error: "User with this email was not found" }, { status: 404 });
		}
		targetUserId = matched.id;
	}

	const member = await addSharedDriveMember(env.DB, id, targetUserId, parsed.data.role);

	const driveRole = parsed.data.role === "viewer" ? "view" : "edit";
	try {
		const [existingShare] = await db
			.select({ id: driveShares.id })
			.from(driveShares)
			.where(and(eq(driveShares.itemId, id), eq(driveShares.userId, targetUserId)))
			.limit(1);
		if (existingShare) {
			await db.update(driveShares).set({ role: driveRole }).where(eq(driveShares.id, existingShare.id));
		} else {
			await db.insert(driveShares).values({
				id: newId("dsh"),
				itemId: id,
				userId: targetUserId,
				role: driveRole,
			});
		}
	} catch {
		// Non-fatal if backing folder was removed.
	}

	return NextResponse.json({ member }, { status: 201 });
}

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	const denied = await requireManager(env, request);
	if (denied) return denied;

	const { id } = await params;
	const userId = new URL(request.url).searchParams.get("userId")?.trim();
	if (!userId) {
		return NextResponse.json({ error: "userId query parameter is required" }, { status: 400 });
	}
	await removeSharedDriveMember(env.DB, id, userId);

	try {
		const db = getDb(env);
		await db.delete(driveShares).where(and(eq(driveShares.itemId, id), eq(driveShares.userId, userId)));
	} catch {
		// Non-fatal.
	}

	return NextResponse.json({ ok: true });
}
