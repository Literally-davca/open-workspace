import { NextResponse } from "next/server";
import { requireTablesApiKey } from "@/lib/tables/api-auth";
import { NO_STORE, readJsonBody, tablesErrorResponse } from "@/lib/tables/http";
import { createRecord, listRecords } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string }> };

/** GET records (tables:read). Query: viewId, search, limit (max 1000), offset. Response carries page {limit, offset, total, hasMore}. */
export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesApiKey(request, false);
	if (error) return error;
	try {
		const url = new URL(request.url);
		const result = await listRecords(env.DB, actor!, (await params).tableId, {
			viewId: url.searchParams.get("viewId") ?? undefined,
			search: url.searchParams.get("search") ?? undefined,
			limit: Number(url.searchParams.get("limit")) || undefined,
			offset: Number(url.searchParams.get("offset")) || undefined,
		});
		return NextResponse.json(
			{ table: result.table, records: result.records, groups: result.groups, linked: result.linked, people: result.people, page: result.page },
			NO_STORE,
		);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

/** POST a record { values: { fieldId: value } } (tables:write, editor access). */
export async function POST(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesApiKey(request, true);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const record = await createRecord(env.DB, actor!, (await params).tableId, body.values ?? {});
		return NextResponse.json({ record }, { status: 201, ...NO_STORE });
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
