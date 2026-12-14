import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	await env.DB
		.prepare(`DELETE FROM ep_workspace_templates WHERE id = ? AND owner_id = ?`)
		.bind(id, user.id)
		.run();
	return NextResponse.json({ ok: true });
}
