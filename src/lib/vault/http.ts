/* Shared guards for the OpenVault API routes (module on + admin only). */

import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureVaultTables } from "./store";

/**
 * Fail-closed module gate: with OpenVault off, every route answers as if
 * the module did not exist. The "vault" module id is registered by the
 * integration patch (modules registry); until then this is a type error
 * by design, like the other wave-3 modules.
 */
export async function requireVaultModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "vault"))) {
		return { env, error: NextResponse.json({ error: "OpenVault module is disabled" }, { status: 404 }) };
	}
	await ensureVaultTables(env.DB);
	return { env, error: null };
}

/**
 * Vault data spans every user's mail, files and chats, so the whole API
 * is admin-only — there is no per-user vault view.
 */
export async function requireVaultAdmin(request: Request) {
	const gate = await requireVaultModule();
	if (gate.error) return { env: gate.env, user: null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		if (!isAdmin(user)) {
			return { env: gate.env, user: null, error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
		}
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
