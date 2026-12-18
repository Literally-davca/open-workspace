import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getFontById } from "@/lib/workspace/fonts";

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	const font = await getFontById(env.DB, id);
	if (!font) {
		return NextResponse.json({ error: "Font not found" }, { status: 404 });
	}
	if (font.scope === "workspace" && user.role !== "admin") {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (font.scope === "user" && font.ownerId !== user.id) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	for (const v of font.variants) {
		await env.BUCKET.delete(v.r2Key).catch(() => undefined);
	}
	await env.DB.prepare(`DELETE FROM ep_fonts WHERE id = ?`).bind(id).run();
	return NextResponse.json({ ok: true });
}
