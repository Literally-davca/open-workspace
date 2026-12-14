import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { EP_FEATURE_KEYS, getFeatureFlags, setFeatureFlag, type EpFeatureKey } from "@/lib/features/ep-features";
import { readJsonBody } from "@/lib/http/request";

const patchSchema = z.object({
	key: z.enum(EP_FEATURE_KEYS as [EpFeatureKey, ...EpFeatureKey[]]),
	enabled: z.boolean(),
});

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const features = await getFeatureFlags(env);
	return NextResponse.json({ features }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageUsers) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid feature flag payload" }, { status: 400 });
	}

	try {
		const updated = await setFeatureFlag(env.DB, parsed.data.key, parsed.data.enabled, env);
		return NextResponse.json({ feature: updated });
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : "Could not update feature" }, { status: 409 });
	}
}
