/*
 * API-key auth for the public OpenWarehouse REST API (/api/v1/warehouse/...),
 * following the OpenTables pattern: a personal API key carrying the
 * `warehouse:read` scope may read, `warehouse:write` may also record
 * movements (still subject to the key owner's warehouse role). App
 * passwords, device keys and admin keys never authenticate here, and the
 * module gate applies to keys exactly as to sessions.
 */

import { NextResponse } from "next/server";
import { authenticateApiRequest, hasScope } from "@/lib/api/key-auth";
import { ADMIN_API_KEY_SCOPES } from "@/lib/api/scopes";
import { requireWarehouseModule } from "./http";
import { accessLevelAtLeast, checkModuleAccess } from "@/lib/workspace/module-access";
import { warehouseAccess } from "./service";
import type { WarehouseActor } from "./service";

export async function requireWarehouseApiKey(request: Request, write: boolean) {
	const gate = await requireWarehouseModule();
	if (gate.error) return { env: gate.env, actor: null as WarehouseActor | null, error: gate.error };
	const key = await authenticateApiRequest(gate.env, request);
	if (!key || key.keyKind === "app" || key.keyKind === "device") {
		return {
			env: gate.env,
			actor: null as WarehouseActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }),
		};
	}
	if (key.scopes.some((scope) => (ADMIN_API_KEY_SCOPES as readonly string[]).includes(scope))) {
		return {
			env: gate.env,
			actor: null as WarehouseActor | null,
			error: NextResponse.json({ error: "Admin keys cannot use the warehouse API" }, { status: 403 }),
		};
	}
	const required = write ? "warehouse:write" : "warehouse:read";
	if (!hasScope(key.scopes, required)) {
		return {
			env: gate.env,
			actor: null as WarehouseActor | null,
			error: NextResponse.json({ error: `This key lacks the ${required} scope` }, { status: 403 }),
		};
	}
	const actor: WarehouseActor = { id: key.userId, email: key.email, name: key.user.name, role: key.user.role };
	const check = await checkModuleAccess(gate.env.DB, key.user, "warehouse", write ? "write" : "read");
	if (!check.allowed) {
		const legacy = check.explicit ? "none" : await warehouseAccess(gate.env.DB, actor);
		const legacyLevel = legacy === "admin" || legacy === "manager" ? "manager" : legacy === "keeper" ? "write" : "none";
		if (!accessLevelAtLeast(legacyLevel, check.required)) {
			return { env: gate.env, actor: null as WarehouseActor | null, error: NextResponse.json({ error: "OpenWarehouse access denied" }, { status: 403 }) };
		}
	}
	return { env: gate.env, actor, error: null };
}
