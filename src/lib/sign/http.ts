/* Shared guards for the OpenSign API routes (module on + signed in). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureSignTables } from "./store";

/**
 * Fail-closed module gate: with OpenSign off, every route (including the
 * public signing link) answers as if the module did not exist.
 */
export async function requireSignModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "sign"))) {
		return { env, error: NextResponse.json({ error: "OpenSign module is disabled" }, { status: 404 }) };
	}
	await ensureSignTables(env.DB);
	return { env, error: null };
}

export async function requireSignUser(request: Request) {
	const gate = await requireSignModule();
	if (gate.error) return { env: gate.env, user: null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		return { env: gate.env, user, error: null };
	} catch {
		return { env: gate.env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export function checkMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

export const NO_STORE = { headers: { "Cache-Control": "no-store" } };
