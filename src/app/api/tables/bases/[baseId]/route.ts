import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { deleteBase, getBaseDetail, updateBase } from "@/lib/tables/service";

type Params = { params: Promise<{ baseId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		return NextResponse.json(await getBaseDetail(env.DB, actor!, (await params).baseId), NO_STORE);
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
		const base = await updateBase(env.DB, actor!, (await params).baseId, await readJsonBody(request));
		return NextResponse.json({ base }, NO_STORE);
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
		await deleteBase(env.DB, actor!, (await params).baseId);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
