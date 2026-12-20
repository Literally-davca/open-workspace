import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { canManageMailGroup, deleteMailGroup, getMailGroupById, updateMailGroup } from "@/lib/email/groups";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const patchSchema = z.object({
	displayName: z.string().trim().max(120).nullable().optional(),
	allowExternalSenders: z.boolean().optional(),
	enabled: z.boolean().optional(),
	managerUserId: z.string().trim().max(160).nullable().optional(),
	replyToMode: z.enum(["group", "sender"]).optional(),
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
		return { user, isAdmin, group };
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function PATCH(request: Request, { params }: Params) {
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
	const parsed = patchSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid group payload" }, { status: 400 });
	// Only admins assign the manager or disable a group; managers edit the rest.
	if (!auth.isAdmin && (parsed.data.managerUserId !== undefined || parsed.data.enabled !== undefined)) {
		return NextResponse.json({ error: "Only an admin can change the group manager or enabled state" }, { status: 403 });
	}
	const group = await updateMailGroup(env.DB, id, parsed.data);
	return NextResponse.json({ group });
}

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const auth = await authorize(env, request, id);
	if (auth.error) return auth.error;
	if (!auth.isAdmin) return NextResponse.json({ error: "Only an admin can delete a group" }, { status: 403 });
	await deleteMailGroup(env.DB, id);
	return NextResponse.json({ ok: true });
}
