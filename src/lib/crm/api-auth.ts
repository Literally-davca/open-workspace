/*
 * API-key auth for the public OpenCRM REST API (/api/v1/crm/...), following
 * the OpenTables pattern: a personal API key carrying the `crm:read` scope
 * may read, `crm:write` may also create/update/delete. CRM is admin-only,
 * so the key owner must be an administrator too. App passwords, device
 * keys and admin keys never authenticate here, and the module gate applies
 * to keys exactly as to sessions.
 */

import { NextResponse } from "next/server";
import { authenticateApiRequest, hasScope } from "@/lib/api/key-auth";
import { ADMIN_API_KEY_SCOPES } from "@/lib/api/scopes";
import { requireCrmModule } from "./http";
import { hasModuleAccess } from "@/lib/workspace/module-access";
import type { CrmActor } from "./service";

export async function requireCrmApiKey(request: Request, write: boolean) {
	const gate = await requireCrmModule();
	if (gate.error) return { env: gate.env, actor: null as CrmActor | null, error: gate.error };
	const key = await authenticateApiRequest(gate.env, request);
	if (!key || key.keyKind === "app" || key.keyKind === "device") {
		return {
			env: gate.env,
			actor: null as CrmActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }),
		};
	}
	if (key.scopes.some((scope) => (ADMIN_API_KEY_SCOPES as readonly string[]).includes(scope))) {
		return {
			env: gate.env,
			actor: null as CrmActor | null,
			error: NextResponse.json({ error: "Admin keys cannot use the CRM API" }, { status: 403 }),
		};
	}
	const allowed = await hasModuleAccess(gate.env.DB, key.user, "crm", write ? "write" : "read");
	if (!allowed) {
		return {
			env: gate.env,
			actor: null as CrmActor | null,
			error: NextResponse.json({ error: "OpenCRM access denied" }, { status: 403 }),
		};
	}
	const required = write ? "crm:write" : "crm:read";
	if (!hasScope(key.scopes, required) && !(write && hasScope(key.scopes, "crm:write"))) {
		return {
			env: gate.env,
			actor: null as CrmActor | null,
			error: NextResponse.json({ error: `This key lacks the ${required} scope` }, { status: 403 }),
		};
	}
	const actor: CrmActor = { id: key.userId, email: key.email, name: key.user.name, role: key.user.role };
	return { env: gate.env, actor, error: null };
}
