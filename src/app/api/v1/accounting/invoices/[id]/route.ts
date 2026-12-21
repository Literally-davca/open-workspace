import { NextResponse } from "next/server";
import { requireAccountingApiKey } from "@/lib/accounting/api-auth";
import { accountingErrorResponse, NO_STORE } from "@/lib/accounting/http";
import { getInvoice } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

/** GET /api/v1/accounting/invoices/[id] — scope accounting:read. */
export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireAccountingApiKey(request, false);
	if (error) return error;
	try {
		return NextResponse.json({ invoice: await getInvoice(env.DB, actor!, (await params).id) }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
