import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { deleteRecord, getRecord, updateRecord } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string; recordId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const { tableId, recordId } = await params;
		return NextResponse.json(await getRecord(env.DB, actor!, tableId, recordId), NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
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
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const { tableId, recordId } = await params;
		await deleteRecord(env.DB, actor!, tableId, recordId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
