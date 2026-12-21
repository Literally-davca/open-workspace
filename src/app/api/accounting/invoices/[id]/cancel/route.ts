import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, requireAccountingUser } from "@/lib/accounting/http";
import { cancelInvoice } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const invoice = await cancelInvoice(env.DB, actor!, (await params).id);
		return NextResponse.json({ invoice }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
