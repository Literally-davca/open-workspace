import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingUser } from "@/lib/accounting/http";
import { listTransactions, saveTransaction } from "@/lib/accounting/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const transactions = await listTransactions(env.DB, actor!, {
			kind: params.get("kind") ?? undefined,
			search: params.get("search") ?? undefined,
		});
		return NextResponse.json({ transactions }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}

export async function POST(request: Request) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const transaction = await saveTransaction(env.DB, actor!, await readJsonBody(request));
		return NextResponse.json({ transaction }, { status: 201, ...NO_STORE });
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
