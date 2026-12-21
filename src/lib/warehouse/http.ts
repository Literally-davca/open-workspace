/* Shared guards for the OpenWarehouse API routes (module on + signed in). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { WarehouseError, type WarehouseActor } from "./service";
import { ensureWarehouseTables } from "./store";

/**
 * Fail-closed module gate: with OpenWarehouse off (the default), every
 * route — including the /api/v1 key API — answers as if the module did
 * not exist.
 */
export async function requireWarehouseModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "warehouse"))) {
		return { env, error: NextResponse.json({ error: "OpenWarehouse module is disabled" }, { status: 404 }) };
	}
	await ensureWarehouseTables(env.DB);
	return { env, error: null };
}

export async function requireWarehouseUser(request: Request) {
	const gate = await requireWarehouseModule();
	if (gate.error) return { env: gate.env, actor: null as WarehouseActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		const actor: WarehouseActor = { id: user.id, email: user.email, name: user.name, role: user.role };
		return { env: gate.env, actor, error: null };
	} catch {
		return {
			env: gate.env,
			actor: null as WarehouseActor | null,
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

export function warehouseErrorResponse(error: unknown): NextResponse {
	if (error instanceof WarehouseError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new WarehouseError("Request body must be a JSON object");
	}
	return body as Record<string, unknown>;
}
