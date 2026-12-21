import { NextResponse } from "next/server";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingUser } from "@/lib/accounting/http";
import { deletePartner, savePartner } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const partner = await savePartner(env.DB, actor!, await readJsonBody(request), (await params).id);
		return NextResponse.json({ partner }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}

export async function DELETE(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		await deletePartner(env.DB, actor!, (await params).id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
