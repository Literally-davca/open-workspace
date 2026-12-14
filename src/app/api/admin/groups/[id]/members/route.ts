import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { addMailGroupMember, removeMailGroupMember } from "@/lib/email/groups";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const memberSchema = z.object({
	targetAddress: z.string().trim().email().max(255),
	canSendAs: z.boolean().optional(),
});

async function requireGroupsAdmin(env: CloudflareEnv, request: Request): Promise<NextResponse | null> {
	try {
		const user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageDomainsAndGroups) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
		return null;
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const denied = await requireGroupsAdmin(env, request);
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
		return NextResponse.json({ error: "Invalid member email", details: parsed.error.flatten() }, { status: 400 });
	}

	try {
		const member = await addMailGroupMember(env.DB, {
			groupId: id,
			targetAddress: parsed.data.targetAddress,
			canSendAs: parsed.data.canSendAs,
		});
		return NextResponse.json({ member }, { status: 201 });
	} catch (error) {
		const message = error instanceof Error ? error.message : "Could not add member";
		const conflict = /unique|duplicate/i.test(message);
		return NextResponse.json({ error: conflict ? "Member already in group" : message }, { status: conflict ? 409 : 400 });
	}
}

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	const denied = await requireGroupsAdmin(env, request);
	if (denied) return denied;

	const { id } = await params;
	const targetAddress = new URL(request.url).searchParams.get("targetAddress")?.trim();
	if (!targetAddress) {
		return NextResponse.json({ error: "targetAddress query parameter is required" }, { status: 400 });
	}
	await removeMailGroupMember(env.DB, id, targetAddress);
	return NextResponse.json({ ok: true });
}
