import { NextResponse } from "next/server";
import { requireAccountingApiKey } from "@/lib/accounting/api-auth";
import { accountingErrorResponse, NO_STORE, readJsonBody } from "@/lib/accounting/http";
import { createInvoiceDraft, listInvoices } from "@/lib/accounting/service";

/**
 * GET /api/v1/accounting/invoices — scope accounting:read.
 * POST creates a DRAFT only (accounting:write); issuing stays a user action.
 * The key owner must also be an admin or an admin-selected user.
 */
export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingApiKey(request, false);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const invoices = await listInvoices(env.DB, actor!, {
			direction: params.get("direction") ?? undefined,
			status: params.get("status") ?? undefined,
			search: params.get("search") ?? undefined,
		});
		return NextResponse.json({ invoices }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}

export async function POST(request: Request) {
	const { env, actor, error } = await requireAccountingApiKey(request, true);
	if (error) return error;
	try {
		const invoice = await createInvoiceDraft(env.DB, actor!, await readJsonBody(request));
		return NextResponse.json({ invoice }, { status: 201, ...NO_STORE });
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
