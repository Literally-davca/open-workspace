import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { shareBase, unshareBase } from "@/lib/tables/service";

type Params = { params: Promise<{ baseId: string }> };

/** Share a base with a workspace account as viewer/editor (owner only). */
export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const members = await shareBase(env.DB, actor!, (await params).baseId, await readJsonBody(request));
		return NextResponse.json({ members }, NO_STORE);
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
		const body = await readJsonBody(request);
		const members = await unshareBase(env.DB, actor!, (await params).baseId, String(body.userId ?? ""));
		return NextResponse.json({ members }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
