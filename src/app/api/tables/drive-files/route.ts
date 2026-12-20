import { NextResponse } from "next/server";
import { checkMutationOrigin, NO_STORE, readJsonBody, requireTablesUser, tablesErrorResponse } from "@/lib/tables/http";
import { listAttachableDriveFiles } from "@/lib/tables/service";

/** Drive files the signed-in user may attach to a record (picker). */
export async function GET(request: Request) {
	const { env, actor, error } = await requireTablesUser(request);
	if (error) return error;
	try {
		const q = new URL(request.url).searchParams.get("q") ?? "";
		return NextResponse.json({ files: await listAttachableDriveFiles(env.DB, actor!, q) }, NO_STORE);
	} catch (e) {
		return tablesErrorResponse(e);
	}
}
