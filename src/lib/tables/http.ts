/* Shared guards for the OpenTables API routes (module on + signed in). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { TablesError, type TablesActor } from "./service";
import { ensureTablesTables } from "./store";

/**
 * Fail-closed module gate: with OpenTables off (the default), every route —
 * including the public share link and the /api/v1 key API — answers as if the
 * module did not exist.
 */
export async function requireTablesModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "tables"))) {
		return { env, error: NextResponse.json({ error: "OpenTables module is disabled" }, { status: 404 }) };
	}
	await ensureTablesTables(env.DB);
	return { env, error: null };
}

export async function requireTablesUser(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const gate = await requireTablesModule();
	if (gate.error) return { env: gate.env, actor: null as TablesActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		const actor: TablesActor = { id: user.id, email: user.email, name: user.name };
		const check = await checkModuleAccess(gate.env.DB, { ...user }, "tables", minLevel ?? request);
		if (!check.allowed) {
			return { env: gate.env, actor: null as TablesActor | null, error: NextResponse.json({ error: "OpenTables access denied" }, { status: 403 }) };
		}
		return { env: gate.env, actor, error: null };
	} catch {
		return {
			env: gate.env,
			actor: null as TablesActor | null,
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

export function tablesErrorResponse(error: unknown): NextResponse {
	if (error instanceof TablesError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new TablesError("Request body must be a JSON object");
	}
	return body as Record<string, unknown>;
}
