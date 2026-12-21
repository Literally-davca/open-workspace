/* Shared guards for the OpenCRM API routes (module on + signed-in admin). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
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
 * CRM is for administrators: a signed-in non-admin gets 403 (the module
 * exists, their account just may not use it), matching the admin-only
 * launcher tile. The service layer checks the role again.
 */
export async function requireCrmAdmin(request: Request) {
	const gate = await requireCrmModule();
	if (gate.error) return { env: gate.env, actor: null as CrmActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		if (user.role !== "admin") {
			return {
				env: gate.env,
				actor: null as CrmActor | null,
				error: NextResponse.json({ error: "OpenCRM is for administrators only" }, { status: 403 }),
			};
		}
		const actor: CrmActor = { id: user.id, email: user.email, name: user.name, role: user.role };
		return { env: gate.env, actor, error: null };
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
