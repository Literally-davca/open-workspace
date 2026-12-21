import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingUser } from "@/lib/accounting/http";
import { listPartners, savePartner } from "@/lib/accounting/service";

export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		return NextResponse.json({ partners: await listPartners(env.DB, actor!) }, NO_STORE);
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
		const partner = await savePartner(env.DB, actor!, await readJsonBody(request));
		return NextResponse.json({ partner }, { status: 201, ...NO_STORE });
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
