/*
 * API-key auth for the public OpenAccounting REST API (/api/v1/accounting/…),
 * following the tables pattern: a personal API key carrying the
 * `accounting:read` scope may read, `accounting:write` may also create
 * drafts and record payments. App passwords, device keys and admin keys
 * never authenticate here, the module gate applies to keys exactly as to
 * sessions, and the key owner must be an admin or an admin-selected user —
 * a scope alone never grants accounting access.
 */

import { NextResponse } from "next/server";
import { authenticateApiRequest, hasScope } from "@/lib/api/key-auth";
import { ADMIN_API_KEY_SCOPES } from "@/lib/api/scopes";
import { requireAccountingModule } from "./http";
import { accountingAccessLevel, type AccountingActor } from "./service";
import { accessLevelAtLeast } from "@/lib/workspace/module-access";

export async function requireAccountingApiKey(request: Request, write: boolean) {
	const gate = await requireAccountingModule();
	if (gate.error) return { env: gate.env, actor: null as AccountingActor | null, error: gate.error };
	const key = await authenticateApiRequest(gate.env, request);
	if (!key || key.keyKind === "app" || key.keyKind === "device") {
		return {
			env: gate.env,
			actor: null as AccountingActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }),
		};
	}
	if (key.scopes.some((scope) => (ADMIN_API_KEY_SCOPES as readonly string[]).includes(scope))) {
		return {
			env: gate.env,
			actor: null as AccountingActor | null,
			error: NextResponse.json({ error: "Admin keys cannot use the accounting API" }, { status: 403 }),
		};
	}
	const required = write ? "accounting:write" : "accounting:read";
	if (!hasScope(key.scopes, required) && !(write && hasScope(key.scopes, "accounting:write"))) {
		return {
			env: gate.env,
			actor: null as AccountingActor | null,
			error: NextResponse.json({ error: `This key lacks the ${required} scope` }, { status: 403 }),
		};
	}
	const actor: AccountingActor = { id: key.userId, email: key.email, name: key.user.name, role: key.user.role };
	if (!accessLevelAtLeast(await accountingAccessLevel(gate.env.DB, actor), write ? "write" : "read")) {
		return {
			env: gate.env,
			actor: null as AccountingActor | null,
			error: NextResponse.json(
				{ error: "OpenAccounting is only for administrators and users an administrator selected" },
				{ status: 403 },
			),
		};
	}
	return { env: gate.env, actor, error: null };
}
