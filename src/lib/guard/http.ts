/* Shared guards for the OpenGuard API routes (module on + admin only: Guard lives in Admin settings, not among the apps). */

import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureGuardTables } from "./store";

/**
 * Fail-closed module gate: with OpenGuard off, every route answers as if
 * the module did not exist. NOTE for integration: "guard" is added to
 * WorkspaceModuleId by the coordinator; until then this literal is the one
 * expected tsc error.
 */
export async function requireGuardModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "guard"))) {
		return { env, error: NextResponse.json({ error: "OpenGuard module is disabled" }, { status: 404 }) };
	}
	await ensureGuardTables(env.DB);
	return { env, error: null };
}

/** Signed-in user; callers add the admin check below. */
export async function requireGuardUser(request: Request) {
	const gate = await requireGuardModule();
	if (gate.error) return { env: gate.env, user: null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		return { env: gate.env, user, error: null };
	} catch {
		return { env: gate.env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

/** Rules and incidents are admin-only: they describe org policy and other people's findings. */
export async function requireGuardAdmin(request: Request) {
	const auth = await requireGuardUser(request);
	if (auth.error) return auth;
	if (!isAdmin(auth.user!)) {
		return { env: auth.env, user: null, error: NextResponse.json({ error: "Admin only" }, { status: 403 }) };
	}
	return auth;
}

export function checkMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

export const NO_STORE = { headers: { "Cache-Control": "no-store" } };
