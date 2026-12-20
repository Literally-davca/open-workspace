import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { exportTableCsv } from "@/lib/tables/service";

type Params = { params: Promise<{ tableId: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const { filename, csv } = await exportTableCsv(env.DB, actor!, (await params).tableId);
		return new NextResponse(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${filename}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
