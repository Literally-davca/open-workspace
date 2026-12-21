import { NextResponse } from "next/server";
import { accountingErrorResponse, NO_STORE, requireAccountingUser } from "@/lib/accounting/http";
import { accountingOverview } from "@/lib/accounting/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ overview: await accountingOverview(env.DB, actor!) }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
