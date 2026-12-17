import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const updateTemplateSchema = z
	.object({
		name: z.string().trim().min(1).max(120).optional(),
		description: z.string().trim().max(300).optional(),
		isShared: z.boolean().optional(),
	})
	.refine((value) => value.name !== undefined || value.description !== undefined || value.isShared !== undefined, {
		message: "Nothing to update",
	});

/** Rename, re-describe, or share/unshare one of the caller's own templates. */
export async function PATCH(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const parsed = updateTemplateSchema.safeParse(await readJsonBody(request, 16 * 1024).catch(() => null));
	if (!parsed.success) return NextResponse.json({ error: "Invalid template payload" }, { status: 400 });
	const { id } = await params;
	const sets: string[] = [];
	const binds: unknown[] = [];
	if (parsed.data.name !== undefined) {
		sets.push("name = ?");
		binds.push(parsed.data.name);
	}
	if (parsed.data.description !== undefined) {
		sets.push("description = ?");
		binds.push(parsed.data.description);
	}
	if (parsed.data.isShared !== undefined) {
		sets.push("is_shared = ?");
		binds.push(parsed.data.isShared ? 1 : 0);
	}
	sets.push("updated_at = ?");
	binds.push(Date.now(), id, user.id);
	const result = await env.DB
		.prepare(`UPDATE ep_workspace_templates SET ${sets.join(", ")} WHERE id = ? AND owner_id = ?`)
		.bind(...binds)
		.run();
	if (!result.meta?.changes) return NextResponse.json({ error: "Template not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const { id } = await params;
	const result = await env.DB
		.prepare(`DELETE FROM ep_workspace_templates WHERE id = ? AND owner_id = ?`)
		.bind(id, user.id)
		.run();
	if (!result.meta?.changes) return NextResponse.json({ error: "Template not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
