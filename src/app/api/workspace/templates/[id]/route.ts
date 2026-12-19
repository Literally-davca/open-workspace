import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { isTemplateKind } from "@/lib/workspace/templates";
import { isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";

/**
 * The template's kind decides which editor module owns it; a disabled
 * module's templates cannot be renamed/shared/deleted through the API
 * either (same gate as create/list). Foreign or missing ids stay 404.
 */
async function templateGateError(env: ReturnType<typeof getEnv>, id: string, userId: string) {
	const row = await env.DB
		.prepare(`SELECT kind FROM ep_workspace_templates WHERE id = ? AND owner_id = ? LIMIT 1`)
		.bind(id, userId)
		.first<{ kind: string }>()
		.catch(() => null);
	if (!row) return NextResponse.json({ error: "Template not found" }, { status: 404 });
	if (isTemplateKind(row.kind) && !(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[row.kind]))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	return null;
}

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
	const gateError = await templateGateError(env, id, user.id);
	if (gateError) return gateError;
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
	const gateError = await templateGateError(env, id, user.id);
	if (gateError) return gateError;
	const result = await env.DB
		.prepare(`DELETE FROM ep_workspace_templates WHERE id = ? AND owner_id = ?`)
		.bind(id, user.id)
		.run();
	if (!result.meta?.changes) return NextResponse.json({ error: "Template not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
