import { NextResponse } from "next/server";
import { requireTablesApiKey } from "@/lib/tables/api-auth";
import { NO_STORE, readJsonBody, tablesErrorResponse } from "@/lib/tables/http";
import { deleteRecord, getRecord, updateRecord } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string; recordId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesApiKey(request, false);
	if (error) return error;
	try {
		const { tableId, recordId } = await params;
		return NextResponse.json(await getRecord(env.DB, actor!, tableId, recordId), NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

/** PATCH a record { values: { fieldId: value } } — only given fields change. */
export async function PATCH(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesApiKey(request, true);
	if (error) return error;
	try {
		const { tableId, recordId } = await params;
		const body = await readJsonBody(request);
		const record = await updateRecord(env.DB, actor!, tableId, recordId, body.values ?? {});
		return NextResponse.json({ record }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

export async function DELETE(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesApiKey(request, true);
	if (error) return error;
	try {
		const { tableId, recordId } = await params;
		await deleteRecord(env.DB, actor!, tableId, recordId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
