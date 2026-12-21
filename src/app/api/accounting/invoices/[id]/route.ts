import { NextResponse } from "next/server";
import { invoiceSpayd } from "@/lib/accounting/core";
import { accountingErrorResponse, checkMutationOrigin, NO_STORE, readJsonBody, requireAccountingUser } from "@/lib/accounting/http";
import { deleteInvoiceDraft, getAccountingSettings, getInvoice, updateInvoice } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const invoice = await getInvoice(env.DB, actor!, (await params).id);
		const settings = await getAccountingSettings(env.DB);
		return NextResponse.json({ invoice, spayd: invoiceSpayd(invoice, settings) }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}

export async function PATCH(request: Request, { params }: Params) {
	const origin = checkMutationOrigin(request);
	if (origin) return origin;
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const invoice = await updateInvoice(env.DB, actor!, (await params).id, await readJsonBody(request));
		return NextResponse.json({ invoice }, NO_STORE);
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
		await deleteInvoiceDraft(env.DB, actor!, (await params).id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
