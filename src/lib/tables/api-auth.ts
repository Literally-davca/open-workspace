/*
 * API-key auth for the public OpenTables REST API (/api/v1/tables/...),
 * following the calendar pattern: a personal API key carrying the
 * `tables:read` scope may read, `tables:write` may also create/update/delete
 * records. App passwords, device keys and admin keys never authenticate
 * here, and the module gate applies to keys exactly as to sessions.
 */

import { NextResponse } from "next/server";
import { authenticateApiRequest, hasScope } from "@/lib/api/key-auth";
import { ADMIN_API_KEY_SCOPES } from "@/lib/api/scopes";
import { requireTablesModule } from "./http";
import { checkModuleAccess } from "@/lib/workspace/module-access";
import type { TablesActor } from "./service";

export async function requireTablesApiKey(request: Request, write: boolean) {
	const gate = await requireTablesModule();
	if (gate.error) return { env: gate.env, actor: null as TablesActor | null, error: gate.error };
	const key = await authenticateApiRequest(gate.env, request);
	if (!key || key.keyKind === "app" || key.keyKind === "device") {
		return {
			env: gate.env,
			actor: null as TablesActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }),
		};
	}
	if (key.scopes.some((scope) => (ADMIN_API_KEY_SCOPES as readonly string[]).includes(scope))) {
		return {
			env: gate.env,
			actor: null as TablesActor | null,
			error: NextResponse.json({ error: "Admin keys cannot use the tables API" }, { status: 403 }),
		};
	}
	const required = write ? "tables:write" : "tables:read";
	if (!hasScope(key.scopes, required) && !(write && hasScope(key.scopes, "tables:write"))) {
		return {
			env: gate.env,
			actor: null as TablesActor | null,
			error: NextResponse.json({ error: `This key lacks the ${required} scope` }, { status: 403 }),
		};
	}
	const actor: TablesActor = { id: key.userId, email: key.email, name: key.user.name };
	const check = await checkModuleAccess(gate.env.DB, key.user, "tables", write ? "write" : "read");
	if (!check.allowed) {
		return { env: gate.env, actor: null as TablesActor | null, error: NextResponse.json({ error: "OpenTables access denied" }, { status: 403 }) };
	}
	return { env: gate.env, actor, error: null };
}
