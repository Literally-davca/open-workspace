/* Shared guards for the OpenDashboards API routes (module on + signed in). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { DashboardsError, type DashboardsActor } from "./service";
import { ensureDashboardsTables } from "./store";

/**
 * Fail-closed module gate: with OpenDashboards off (the default), every
 * route answers as if the module did not exist. Only an admin can switch
 * the module on (Admin -> Plugins / Modules); signed-in users then get
 * personal/team dashboards, instance data stays admin-only in service.ts.
 */
export async function requireDashboardsModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "dashboards"))) {
		return { env, error: NextResponse.json({ error: "OpenDashboards module is disabled" }, { status: 404 }) };
	}
	await ensureDashboardsTables(env.DB);
	return { env, error: null };
}

export async function requireDashboardsUser(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const gate = await requireDashboardsModule();
	if (gate.error) return { env: gate.env, actor: null as DashboardsActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		const actor: DashboardsActor = { id: user.id, email: user.email, name: user.name, role: user.role };
		// Business module: admin-only by default, explicit grant for others;
		// read grants cannot create/edit dashboards (method-derived level).
		const check = await checkModuleAccess(gate.env.DB, user, "dashboards", minLevel ?? request);
		if (!check.allowed) {
			return { env: gate.env, actor: null as DashboardsActor | null, error: NextResponse.json({ error: "OpenDashboards access denied" }, { status: 403 }) };
		}
		return { env: gate.env, actor, error: null };
	} catch {
		return {
			env: gate.env,
			actor: null as DashboardsActor | null,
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

export function dashboardsErrorResponse(error: unknown): NextResponse {
	if (error instanceof DashboardsError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new DashboardsError("Request body must be a JSON object");
	}
	return body as Record<string, unknown>;
}
