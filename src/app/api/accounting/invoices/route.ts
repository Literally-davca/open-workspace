import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingUser } from "@/lib/accounting/http";
import { createInvoiceDraft, listInvoices } from "@/lib/accounting/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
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

/** Creates a DRAFT only; issuing is POST /invoices/[id]/issue by the user. */
export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const invoice = await createInvoiceDraft(env.DB, actor!, await readJsonBody(request));
		return NextResponse.json({ invoice }, { status: 201, ...NO_STORE });
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
