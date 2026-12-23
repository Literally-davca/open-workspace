/* Shared guards for the OpenAccounting API routes (module on + selected user/admin). */

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import { AccountingError, hasAccountingAccess, type AccountingActor } from "./service";
import { ensureAccountingTables } from "./store";

/**
 * Fail-closed module gate: with OpenAccounting off (the default), every
 * route answers as if the module did not exist. The one exception is the
 * admin settings route, which must work before the module is switched on.
 */
export async function requireAccountingModule() {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "accounting"))) {
		return { env, error: NextResponse.json({ error: "OpenAccounting module is disabled" }, { status: 404 }) };
	}
	await ensureAccountingTables(env.DB);
	return { env, error: null };
}

const actorOf = (user: { id: string; email: string; name?: string | null; role?: string | null }): AccountingActor => ({
	id: user.id, email: user.email, name: user.name, role: user.role,
});

/** Module on + signed in + central grant (method-derived) or legacy admin-selected user. */
export async function requireAccountingUser(request: Request, minLevel?: Exclude<ModuleAccessLevel, "none">) {
	const gate = await requireAccountingModule();
	if (gate.error) return { env: gate.env, actor: null as AccountingActor | null, error: gate.error };
	try {
		const user = await requireUser(gate.env, request);
		const actor = actorOf(user);
		const check = await checkModuleAccess(gate.env.DB, user, "accounting", minLevel ?? request);
		// Legacy selected users keep full access until an explicit central
		// grant for them/their group/role says otherwise.
		const legacyOk = !check.explicit && (await hasAccountingAccess(gate.env.DB, actor));
		if (!check.allowed && !legacyOk) {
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
	} catch {
		return {
			env: gate.env,
			actor: null as AccountingActor | null,
			error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
		};
	}
}

/**
 * Admin settings access: signed-in admin, module may still be off (the
 * plugin is configured in Admin → Plugins before it is enabled).
 */
export async function requireAccountingAdmin(request: Request) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (user.role !== "admin") {
			return {
				env,
				actor: null as AccountingActor | null,
				error: NextResponse.json({ error: "Only an administrator can change accounting settings" }, { status: 403 }),
			};
		}
		await ensureAccountingTables(env.DB);
		return { env, actor: actorOf(user), error: null };
	} catch {
		return {
			env,
			actor: null as AccountingActor | null,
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

export function accountingErrorResponse(error: unknown): NextResponse {
	if (error instanceof AccountingError) {
		return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	}
	throw error;
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new AccountingError("Request body must be a JSON object");
	}
	return body as Record<string, unknown>;
}
