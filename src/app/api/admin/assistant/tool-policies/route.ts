import { NextResponse } from "next/server";
import { z } from "zod";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import {
	deleteAssistantToolPolicy,
	listAssistantToolPolicies,
	TOOL_CONFIRM_MODES,
	TOOL_POLICY_ACCESS,
	TOOL_POLICY_SUBJECT_TYPES,
	TOOL_POLICY_TARGET_TYPES,
	upsertAssistantToolPolicy,
} from "@/lib/agent/tool-policies";

const upsertSchema = z.object({
	targetType: z.enum(TOOL_POLICY_TARGET_TYPES),
	targetId: z.string().trim().min(1).max(191),
	subjectType: z.enum(TOOL_POLICY_SUBJECT_TYPES),
	subjectId: z.string().trim().min(1).max(191),
	access: z.enum(TOOL_POLICY_ACCESS),
	confirmMode: z.enum(TOOL_CONFIRM_MODES).default("always"),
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
	const policies = await listAssistantToolPolicies(env.DB);
	return NextResponse.json({ policies }, { headers: { "Cache-Control": "no-store" } });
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
		return NextResponse.json({ error: "Invalid tool policy payload", details: parsed.error.flatten() }, { status: 400 });
	}
	const policies = await upsertAssistantToolPolicy(env.DB, {
		id: newId("tpol"),
		...parsed.data,
	});
	return NextResponse.json({ policies }, { headers: { "Cache-Control": "no-store" } });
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
	if (!parsed.success) return NextResponse.json({ error: "Invalid policy id" }, { status: 400 });
	const policies = await deleteAssistantToolPolicy(env.DB, parsed.data.id);
	return NextResponse.json({ policies }, { headers: { "Cache-Control": "no-store" } });
}
