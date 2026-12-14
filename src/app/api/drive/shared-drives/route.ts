import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { createSharedDrive, listSharedDrivesForUser } from "@/lib/drive/shared-drives";
import { readJsonBody } from "@/lib/http/request";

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
	const drives = await listSharedDrivesForUser(env.DB, user.id, isAdmin);
	return NextResponse.json({ sharedDrives: drives }, { headers: { "Cache-Control": "no-store" } });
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
	return NextResponse.json({ sharedDrive: drive }, { status: 201 });
}
