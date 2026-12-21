import { invoicesToCsv, todayString, transactionsToCsv } from "@/lib/accounting/core";
import { accountingErrorResponse, requireAccountingUser } from "@/lib/accounting/http";
import { listInvoices, listTransactions } from "@/lib/accounting/service";

/** GET ?kind=invoices|transactions&direction=issued|received — CSV for the accountant. */
export async function GET(request: Request) {
	const { env, actor, error } = await requireAccountingUser(request);
	if (error) return error;
	try {
		const params = new URL(request.url).searchParams;
		const kind = params.get("kind") === "transactions" ? "transactions" : "invoices";
		const csv = kind === "transactions"
			? transactionsToCsv(await listTransactions(env.DB, actor!))
			: invoicesToCsv(
				await listInvoices(env.DB, actor!, { direction: params.get("direction") ?? undefined }),
				todayString(),
			);
		return new Response(csv, {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="openaccounting-${kind}.csv"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (e) {
		return accountingErrorResponse(e);
	}
}
