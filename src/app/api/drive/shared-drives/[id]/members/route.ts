import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveShares, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import {
	addSharedDriveMember,
	canManageSharedDrive,
	getSharedDrive,
	removeSharedDriveMember,
	type SharedDrive,
} from "@/lib/drive/shared-drives";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

type Params = { params: Promise<{ id: string }> };

const memberSchema = z.object({
	userId: z.string().trim().min(1).max(160),
	role: z.enum(["manager", "editor", "viewer"]).default("editor"),
});

/**
 * The drive must exist in ep_shared_drives and the caller must be a manager of
 * that drive (or the primary admin). Without this, any team manager could write
 * a Drive share onto an arbitrary item id.
 */
async function requireDriveManager(
	env: CloudflareEnv,
	request: Request,
	driveId: string,
): Promise<{ drive: SharedDrive; error: null } | { drive: null; error: NextResponse }> {
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { drive: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return { drive: null, error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) };
	}
	const drive = await getSharedDrive(env.DB, driveId);
	if (!drive || !canManageSharedDrive(drive, user.id, resolveWorkspaceRole(user) === "primary_admin")) {
		return { drive: null, error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
	}
	return { drive, error: null };
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const { drive, error } = await requireDriveManager(env, request, id);
	if (error) return error;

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
	const [matched] = targetUserId.includes("@")
		? await db.select({ id: users.id }).from(users).where(eq(users.email, targetUserId.toLowerCase())).limit(1)
		: await db.select({ id: users.id }).from(users).where(eq(users.id, targetUserId)).limit(1);
	if (!matched) {
		return NextResponse.json({ error: "User was not found" }, { status: 404 });
	}
	targetUserId = matched.id;

	// The creator stays a manager; demoting them could leave the drive ownerless
	// while driveItems.ownerId still points at them.
	if (targetUserId === drive.createdBy && parsed.data.role !== "manager") {
		return NextResponse.json({ error: "The drive creator must remain a manager" }, { status: 409 });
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
	const { id } = await params;
	const { drive, error } = await requireDriveManager(env, request, id);
	if (error) return error;

	const userId = new URL(request.url).searchParams.get("userId")?.trim();
	if (!userId) {
		return NextResponse.json({ error: "userId query parameter is required" }, { status: 400 });
	}
	// Removing the creator would orphan the drive (its root folder is owned by them).
	if (userId === drive.createdBy) {
		return NextResponse.json({ error: "The drive creator cannot be removed" }, { status: 409 });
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
