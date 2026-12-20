import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { deleteView, updateView } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string; viewId: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const { tableId, viewId } = await params;
		const view = await updateView(env.DB, actor!, tableId, viewId, await readJsonBody(request));
		return NextResponse.json({ view }, NO_STORE);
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
		const { tableId, viewId } = await params;
		await deleteView(env.DB, actor!, tableId, viewId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
