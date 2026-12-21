import { NextResponse } from "next/server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingAdmin, requireAccountingUser } from "@/lib/accounting/http";
import { getAccountingSettings, listAccountingUsers, updateAccountingSettings } from "@/lib/accounting/service";

/**
 * Plugin settings. An admin can read/write them while the module is still
 * off (Admin -> Plugins configures before enabling); a selected non-admin
 * user may read the subject settings (never the access list) once the
 * module is on.
 */
export async function GET(request: Request) {
	const admin = await requireAccountingAdmin(request);
	if (!admin.error) {
		try {
			const [settings, users, moduleEnabled] = await Promise.all([
				getAccountingSettings(admin.env.DB),
				listAccountingUsers(admin.env.DB),
				isWorkspaceModuleEnabled(admin.env.DB, "accounting"),
			]);
			return NextResponse.json({ settings, users, moduleEnabled, isAdmin: true }, NO_STORE);
		} catch (e) {
			return accountingErrorResponse(e);
		}
	}
	const { env, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		return NextResponse.json(
			{ settings: await getAccountingSettings(env.DB), moduleEnabled: true, isAdmin: false },
			NO_STORE,
		);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}

export async function PUT(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingAdmin(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const result = await updateAccountingSettings(env.DB, actor!, body.settings ?? body, body.accessUserIds);
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
