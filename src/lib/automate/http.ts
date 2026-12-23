/* Shared guard for the OpenAutomate API routes (module on + signed in). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { ensureAutomateTables } from "./store";

export async function requireAutomateUser(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "automate"))) {
		return { env, user: null, error: NextResponse.json({ error: "OpenAutomate module is disabled" }, { status: 403 }) };
	}
	try {
		const user = await requireUser(env, request);
		const check = await checkModuleAccess(env.DB, user, "automate", minLevel ?? request);
		if (!check.allowed) {
			return { env, user: null, error: NextResponse.json({ error: "OpenAutomate access denied" }, { status: 403 }) };
		}
		await ensureAutomateTables(env.DB);
		return { env, user, error: null };
	} catch {
		return { env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export function checkMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

export const NO_STORE = { headers: { "Cache-Control": "no-store" } };
