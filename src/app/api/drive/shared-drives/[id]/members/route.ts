import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { addSharedDriveMember, removeSharedDriveMember } from "@/lib/drive/shared-drives";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const memberSchema = z.object({
	userId: z.string().trim().min(1).max(128),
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

	const member = await addSharedDriveMember(env.DB, id, parsed.data.userId, parsed.data.role);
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
	return NextResponse.json({ ok: true });
}
