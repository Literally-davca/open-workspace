/* Shared guards for the OpenCRM API routes (module on + signed-in admin). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { CrmError, type CrmActor } from "./service";
import { ensureCrmTables } from "./store";

/**
 * Fail-closed module gate: with OpenCRM off (the default), every route
 * answers as if the module did not exist.
 */
export async function requireCrmModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "crm"))) {
		return { env, error: NextResponse.json({ error: "OpenCRM module is disabled" }, { status: 404 }) };
	}
	await ensureCrmTables(env.DB);
	return { env, error: null };
}

/**
 * Central module access check for OpenCRM: admins always have manager access;
 * non-admins need an explicit grant (read/write/manager) in ep_module_access.
 */
export async function requireCrmAdmin(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const gate = await requireCrmModule();
	if (gate.error) return { env: gate.env, actor: null as CrmActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		// No explicit level: derive it from the method, so a read grant can
		// never write just because a route forgot to ask for "write".
		const { level, allowed } = await checkModuleAccess(gate.env.DB, user, "crm", minLevel ?? request);
		if (!allowed) {
			return {
				env: gate.env,
				actor: null as CrmActor | null,
				error: NextResponse.json({ error: "OpenCRM access denied" }, { status: 403 }),
			};
		}
		const grantedLevel = level as Exclude<ModuleAccessLevel, "none">;
		const actor: CrmActor = { id: user.id, email: user.email, name: user.name, role: grantedLevel === "manager" ? "admin" : user.role, accessLevel: grantedLevel };
		return { env: gate.env, actor, accessLevel: level, error: null };
	} catch {
		return {
			env: gate.env,
			actor: null as CrmActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
		};
	}
}

export function checkMutationOrigin(request: Request): NextResponse | null {
	return hasValidSessionMutationOrigin(request)
		? null
		: NextResponse.json({ error: "Invalid origin" }, { status: 403 });
}

export const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export function crmErrorResponse(error: unknown): NextResponse {
	if (error instanceof CrmError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new CrmError("Request body must be a JSON object");
	}
	return body as Record<string, unknown>;
}
