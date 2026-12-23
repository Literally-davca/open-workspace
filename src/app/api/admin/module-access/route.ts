import { NextResponse } from "next/server";
import { z } from "zod";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { WORKSPACE_MODULES, type WorkspaceModuleId } from "@/lib/workspace/modules";
import {
	deleteModuleAccessGrant,
	listModuleAccessGrants,
	MODULE_ACCESS_LEVELS,
	MODULE_SUBJECT_TYPES,
	upsertModuleAccessGrant,
} from "@/lib/workspace/module-access";

const VALID_MODULE_IDS = new Set<string>(WORKSPACE_MODULES.map((m) => m.id));

const upsertSchema = z.object({
	moduleId: z.string().refine((id) => VALID_MODULE_IDS.has(id), "Unknown module"),
	subjectType: z.enum(MODULE_SUBJECT_TYPES),
	subjectId: z.string().trim().min(1).max(191),
	level: z.enum(MODULE_ACCESS_LEVELS),
});

const deleteSchema = z.object({
	id: z.string().trim().min(1).max(191),
});

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	const grants = await listModuleAccessGrants(env.DB);
	// Org groups for the subject picker (group grants match these ids).
	const groups = await env.DB
		.prepare(`SELECT id, name FROM ep_org_groups ORDER BY name ASC LIMIT 500`)
		.all<{ id: string; name: string }>()
		.then((r) => r.results ?? [])
		.catch(() => []);
	return NextResponse.json({ grants, groups }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = upsertSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid module access payload", details: parsed.error.flatten() }, { status: 400 });
	}
	const grants = await upsertModuleAccessGrant(env.DB, {
		id: newId("macc"),
		moduleId: parsed.data.moduleId as WorkspaceModuleId,
		subjectType: parsed.data.subjectType,
		subjectId: parsed.data.subjectId,
		level: parsed.data.level,
	});
	return NextResponse.json({ grants }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = deleteSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid grant id" }, { status: 400 });
	}
	const grants = await deleteModuleAccessGrant(env.DB, parsed.data.id);
	return NextResponse.json({ grants }, { headers: { "Cache-Control": "no-store" } });
}
