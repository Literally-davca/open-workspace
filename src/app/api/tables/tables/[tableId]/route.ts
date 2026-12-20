import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { deleteTable, renameTable } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const table = await renameTable(env.DB, actor!, (await params).tableId, await readJsonBody(request));
		return NextResponse.json({ table }, NO_STORE);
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
		await deleteTable(env.DB, actor!, (await params).tableId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
