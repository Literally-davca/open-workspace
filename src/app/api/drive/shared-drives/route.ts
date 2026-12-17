import { eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, driveShares, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { createSharedDrive, listSharedDrivesForUser } from "@/lib/drive/shared-drives";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

const createSharedDriveSchema = z.object({
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(500).optional(),
	quotaBytes: z.number().int().positive().nullable().optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const role = resolveWorkspaceRole(user);
	const isAdmin = role === "primary_admin" || role === "admin";
	const canCreate = getRolePermissions(role).canManageTeamShared;
	const drives = await listSharedDrivesForUser(env.DB, user.id, isAdmin);

	const db = getDb(env);
	// Ensure each shared drive has a backing Drive root folder so clicking it opens natively in Drive.
	for (const d of drives) {
		try {
			const [existingFolder] = await db.select({ id: driveItems.id }).from(driveItems).where(eq(driveItems.id, d.id)).limit(1);
			if (!existingFolder) {
				await db.insert(driveItems).values({
					id: d.id,
					ownerId: d.createdBy,
					parentId: null,
					kind: "folder",
					name: d.name,
					size: 0,
					contentType: "inode/directory",
				});
			}
		} catch {
			// Best-effort backfill.
		}
	}

	const memberIds = [...new Set(drives.flatMap((d) => d.members.map((m) => m.userId)))];
	const userMap = new Map<string, { email: string; name: string }>();
	if (memberIds.length > 0) {
		const rows = await db
			.select({ id: users.id, email: users.email, name: users.name })
			.from(users)
			.where(inArray(users.id, memberIds));
		for (const u of rows) {
			userMap.set(u.id, { email: u.email, name: u.name });
		}
	}

	const enriched = drives.map((d) => ({
		...d,
		myRole: d.members.find((m) => m.userId === user.id)?.role ?? null,
		members: d.members.map((m) => ({
			...m,
			email: userMap.get(m.userId)?.email ?? m.userId,
			name: userMap.get(m.userId)?.name ?? m.userId,
		})),
	}));

	return NextResponse.json(
		{ sharedDrives: enriched, canCreate },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageTeamShared) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSharedDriveSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid shared drive payload" }, { status: 400 });
	}

	const drive = await createSharedDrive(env.DB, {
		name: parsed.data.name,
		description: parsed.data.description,
		quotaBytes: parsed.data.quotaBytes,
		createdBy: user.id,
	});

	const db = getDb(env);
	try {
		await db.insert(driveItems).values({
			id: drive.id,
			ownerId: user.id,
			parentId: null,
			kind: "folder",
			name: drive.name,
			size: 0,
			contentType: "inode/directory",
		});
		await db.insert(driveShares).values({
			id: newId("dsh"),
			itemId: drive.id,
			userId: user.id,
			role: "edit",
		});
	} catch {
		// Root folder / share already exists or non-fatal.
	}

	return NextResponse.json({ sharedDrive: drive }, { status: 201 });
}
