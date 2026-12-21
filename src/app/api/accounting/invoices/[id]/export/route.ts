import { buildIsdoc } from "@/lib/accounting/core";
import { accountingErrorResponse, requireAccountingUser } from "@/lib/accounting/http";
import { getAccountingSettings, getInvoice } from "@/lib/accounting/service";

type Params = { params: Promise<{ id: string }> };

/** GET ?format=isdoc — ISDOC 6.0.1 XML for one invoice (accountant import). */
export async function GET(request: Request, { params }: Params) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const invoice = await getInvoice(env.DB, actor!, (await params).id);
		const settings = await getAccountingSettings(env.DB);
		const filename = `faktura-${(invoice.number || invoice.id).replace(/[^A-Za-z0-9-]/g, "-")}.isdoc`;
		return new Response(buildIsdoc(invoice, settings), {
			headers: {
				"Content-Type": "application/xml; charset=utf-8",
				"Content-Disposition": `attachment; filename="${filename}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
