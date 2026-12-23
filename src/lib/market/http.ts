/* Shared guards for the OpenMarket API routes (module on + signed in / admin). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { MarketError } from "./service";
import { ensureMarketTables } from "./store";

/**
 * Fail-closed module gate: with OpenMarket off, every route answers as if
 * the module did not exist. The cast is only until the coordinator adds
 * "market" to WorkspaceModuleId in the shared registry.
 */
export async function requireMarketModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "market" as WorkspaceModuleId))) {
		return { env, error: NextResponse.json({ error: "OpenMarket module is disabled" }, { status: 404 }) };
	}
	await ensureMarketTables(env.DB);
	return { env, error: null };
}

export async function requireMarketUser(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const gate = await requireMarketModule();
	if (gate.error) return { env: gate.env, user: null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		const check = await checkModuleAccess(gate.env.DB, user, "market", minLevel ?? request);
		if (!check.allowed) {
			return { env: gate.env, user: null, error: NextResponse.json({ error: "OpenMarket access denied" }, { status: 403 }) };
		}
		return { env: gate.env, user, error: null };
	} catch {
		return { env: gate.env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

/** Installs, private manifests and tokens are admin-only, always. */
export async function requireMarketAdmin(request: Request) {
	const auth = await requireMarketUser(request);
	if (auth.error) return auth;
	if (auth.user!.role !== "admin") {
		return {
			env: auth.env,
			user: null,
			error: NextResponse.json({ error: "Admin only" }, { status: 403 }),
		};
	}
	return auth;
}

export function checkMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

export const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export function marketErrorResponse(error: unknown): NextResponse {
	if (error instanceof MarketError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}
