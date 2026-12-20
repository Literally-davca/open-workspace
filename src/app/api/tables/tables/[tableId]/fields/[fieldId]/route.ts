import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { deleteField, updateField } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string; fieldId: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const { tableId, fieldId } = await params;
		const field = await updateField(env.DB, actor!, tableId, fieldId, await readJsonBody(request));
		return NextResponse.json({ field }, NO_STORE);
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
		const { tableId, fieldId } = await params;
		await deleteField(env.DB, actor!, tableId, fieldId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
