import { NextResponse } from "next/server";
import { requireTablesApiKey } from "@/lib/tables/api-auth";
import { NO_STORE, readJsonBody, tablesErrorResponse } from "@/lib/tables/http";
import { getBaseDetail, listBases } from "@/lib/tables/service";

/** GET /api/v1/tables/bases — bases the key's owner can access, with schema. Scope: tables:read. */
export async function GET(request: Request) {
	const { env, actor, error } = await requireTablesApiKey(request, false);
	if (error) return error;
	try {
		const bases: unknown[] = [];
		for (const base of await listBases(env.DB, actor!)) {
			const detail = await getBaseDetail(env.DB, actor!, base.id);
			bases.push({ ...base, tables: detail.tables });
		}
		return NextResponse.json({ bases }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
