import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import {
	addMailGroupMember,
	canManageMailGroup,
	getMailGroupById,
	isExternalGroupMember,
	removeMailGroupMember,
} from "@/lib/email/groups";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const memberSchema = z.object({
	targetAddress: z.string().trim().email().max(255),
	canSendAs: z.boolean().optional(),
});

async function authorize(env: CloudflareEnv, request: Request, groupId: string) {
	try {
		const user = await requireUser(env, request);
		const isAdmin = getRolePermissions(resolveWorkspaceRole(user)).canManageDomainsAndGroups;
		const group = await getMailGroupById(env.DB, groupId);
		if (!group) return { error: NextResponse.json({ error: "Group not found" }, { status: 404 }) };
		if (!canManageMailGroup({ id: user.id, isAdmin }, group)) {
			return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
		}
		const domain = await env.DB
			.prepare(`SELECT hostname FROM domains WHERE id = ? LIMIT 1`)
			.bind(group.domainId)
			.first<{ hostname: string }>()
			.catch(() => null);
		return { user, isAdmin, group, hostname: domain?.hostname ?? "" };
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const auth = await authorize(env, request, id);
	if (auth.error) return auth.error;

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
	// External members forward group mail outside the organisation: admin only.
	// A group manager may only add internal members.
	if (!auth.isAdmin && isExternalGroupMember(parsed.data.targetAddress, auth.hostname)) {
		return NextResponse.json({ error: "Only an admin can add external members" }, { status: 403 });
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
	const { id } = await params;
	const auth = await authorize(env, request, id);
	if (auth.error) return auth.error;

	const targetAddress = new URL(request.url).searchParams.get("targetAddress")?.trim();
	if (!targetAddress) {
		return NextResponse.json({ error: "targetAddress query parameter is required" }, { status: 400 });
	}
	if (!auth.isAdmin && isExternalGroupMember(targetAddress, auth.hostname)) {
		return NextResponse.json({ error: "Only an admin can remove external members" }, { status: 403 });
	}
	await removeMailGroupMember(env.DB, id, targetAddress);
	return NextResponse.json({ ok: true });
}
