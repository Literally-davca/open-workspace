import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { createTable } from "@/lib/tables/service";

type Params = { params: Promise<{ baseId: string }> };

export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const table = await createTable(env.DB, actor!, (await params).baseId, await readJsonBody(request));
		return NextResponse.json({ table }, { status: 201, ...NO_STORE });
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
