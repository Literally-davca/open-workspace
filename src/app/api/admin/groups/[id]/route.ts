import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { deleteMailGroup } from "@/lib/email/groups";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageDomainsAndGroups) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const { id } = await params;
	await deleteMailGroup(env.DB, id);
	return NextResponse.json({ ok: true });
}
