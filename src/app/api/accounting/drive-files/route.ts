import { NextResponse } from "next/server";
import { accountingErrorResponse, NO_STORE, requireAccountingUser } from "@/lib/accounting/http";
import { listAttachableDriveFiles } from "@/lib/accounting/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const query = new URL(request.url).searchParams.get("search") ?? "";
		return NextResponse.json({ files: await listAttachableDriveFiles(env.DB, actor!, query) }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
