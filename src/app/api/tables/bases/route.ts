import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { createBase, listBases } from "@/lib/tables/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ bases: await listBases(env.DB, actor!) }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}

export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const base = await createBase(env.DB, actor!, body);
		return NextResponse.json({ base }, { status: 201, ...NO_STORE });
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
