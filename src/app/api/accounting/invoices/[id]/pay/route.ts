import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, requireAccountingUser } from "@/lib/accounting/http";
import { recordInvoicePayment } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const body = await request.json().catch(() => ({}));
		const invoice = await recordInvoicePayment(env.DB, actor!, (await params).id, body ?? {});
		return NextResponse.json({ invoice }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
