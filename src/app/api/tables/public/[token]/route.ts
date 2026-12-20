import { NextResponse } from "next/server";
import { NO_STORE, requireTablesModule, tablesErrorResponse } from "@/lib/tables/http";
import { getPublicBase } from "@/lib/tables/service";

type Params = { params: Promise<{ token: string }> };

/** Public read-only share link. The module gate still applies (fail-closed). */
export async function GET(_request: Request, { params }: Params) {
	const { env, error } = await requireTablesModule();
	if (error) return error;
	try {
		return NextResponse.json(await getPublicBase(env.DB, (await params).token), NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
