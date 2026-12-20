import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { importTableCsv } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string }> };

/** CSV import: JSON body { csv: "..." } or a raw text/csv body. */
export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const contentType = request.headers.get("content-type") ?? "";
		const text = contentType.includes("application/json")
			? String((await readJsonBody(request)).csv ?? "")
			: await request.text();
		if (text.length > 5_000_000) {
			return NextResponse.json({ error: "CSV file is too large" }, { status: 413, ...NO_STORE });
		}
		const result = await importTableCsv(env.DB, actor!, (await params).tableId, text);
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
