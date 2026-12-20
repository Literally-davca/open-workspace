import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { setPublicLink } from "@/lib/tables/service";

type Params = { params: Promise<{ baseId: string }> };

/** Turn the read-only public link on (fresh token = regenerate) or off. Owner only. */
export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const body = await readJsonBody(request);
		const result = await setPublicLink(env.DB, actor!, (await params).baseId, body.enabled === true);
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
