import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, requireAccountingUser } from "@/lib/accounting/http";
import { remindInvoice } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

/** Prepares reminder text for the user to send themselves; sends nothing. */
export async function POST(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const body = (await request.json().catch(() => ({}))) as { locale?: string };
		const locale = body?.locale === "en" ? "en" : "cs";
		const result = await remindInvoice(env.DB, actor!, (await params).id, locale);
		return NextResponse.json(result, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
