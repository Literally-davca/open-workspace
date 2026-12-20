import { NextResponse } from "next/server";
import { z } from "zod";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	getEnabledModulesMap,
	isWorkspaceModuleUnavailable,
	setWorkspaceModuleEnabled,
	WORKSPACE_MODULES,
	type WorkspaceModuleId,
} from "@/lib/workspace/modules";

const VALID_IDS = new Set<string>(WORKSPACE_MODULES.map((m) => m.id));

const updateModuleSchema = z.object({
	moduleId: z.string().refine((id) => VALID_IDS.has(id), "Unknown module"),
	enabled: z.boolean(),
});

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const enabledMap = await getEnabledModulesMap(env.DB);
	return NextResponse.json(
		{
			modules: WORKSPACE_MODULES.map((m) => ({
				...m,
				enabled: enabledMap[m.id],
			})),
			enabledMap,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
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
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateModuleSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid module toggle" }, { status: 400 });
	if (parsed.data.enabled && isWorkspaceModuleUnavailable(parsed.data.moduleId as WorkspaceModuleId)) {
		const def = WORKSPACE_MODULES.find((m) => m.id === parsed.data.moduleId);
		return NextResponse.json({ error: def?.unavailableReason ?? "This module is unavailable" }, { status: 403 });
	}

	const enabledMap = await setWorkspaceModuleEnabled(env.DB, parsed.data.moduleId as WorkspaceModuleId, parsed.data.enabled);
	return NextResponse.json({
		modules: WORKSPACE_MODULES.map((m) => ({
			...m,
			enabled: enabledMap[m.id],
		})),
		enabledMap,
	});
}
