import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { createRecord, listRecords } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const url = new URL(request.url);
		const result = await listRecords(env.DB, actor!, (await params).tableId, {
			viewId: url.searchParams.get("viewId") ?? undefined,
			search: url.searchParams.get("search") ?? undefined,
			limit: Number(url.searchParams.get("limit")) || undefined,
			offset: Number(url.searchParams.get("offset")) || undefined,
		});
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const record = await createRecord(env.DB, actor!, (await params).tableId, body.values ?? {});
		return NextResponse.json({ record }, { status: 201, ...NO_STORE });
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
