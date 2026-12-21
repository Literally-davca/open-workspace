/*
 * OpenAccounting assistant tools, offered through the shared tool registry
 * next to the other workspace modules.
 *
 * Hard boundary (David 2026-12-21): the assistant may PROPOSE an invoice as
 * a draft, check an invoice's náležitosti (required particulars) and
 * summarise receivables. It can never issue, send, pay, cancel or remind —
 * there is deliberately no tool for any of that, and the draft tool goes
 * through createInvoiceDraft, which always stores status 'draft'. Issuing
 * is a user action in the OpenAccounting UI.
 *
 * Tools exist only while the module is on, and every call re-checks the
 * module plus the selected-user/admin access list in the service layer.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { ToolRunContext } from "@/lib/tools/types";
import { checkInvoiceRequirements, effectiveStatus, formatMinor, outstandingMinor, todayString } from "./core";
import {
	accountingOverview,
	createInvoiceDraft,
	getAccountingSettings,
	getInvoice,
	listInvoices,
	requireAccountingAccess,
	type AccountingActor,
} from "./service";

const READ = "mcp:workspace-read";
const WRITE = "mcp:workspace-write";
const id = z.string().min(1).max(191);

const actorOf = (context: ToolRunContext): AccountingActor => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
	role: context.user.role,
});

async function requireAccounting(context: ToolRunContext) {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, "accounting"))) {
		throw new Error("The accounting module is disabled");
	}
	const actor = actorOf(context);
	await requireAccountingAccess(context.env.DB, actor);
	return { db: context.env.DB, actor };
}

const invoiceOut = (invoice: Awaited<ReturnType<typeof listInvoices>>[number]) => ({
	id: invoice.id,
	direction: invoice.direction,
	number: invoice.number || null,
	status: invoice.effectiveStatus,
	partner: invoice.partner.name,
	issueDate: invoice.issueDate,
	dueDate: invoice.dueDate,
	currency: invoice.currency,
	totalMinor: invoice.totalMinor,
	total: formatMinor(invoice.totalMinor, invoice.currency, "cs-CZ"),
	outstandingMinor: invoice.outstandingMinor,
	source: invoice.source,
	url: "/accounting",
});

const accountingToolEntries: ToolEntry[] = [
	{
		name: "accounting_overview",
		description:
			"Summarise OpenAccounting: receivables, payables, overdue invoices, income/expenses this month and year, and the VAT balance. Amounts are in minor units (haléře) plus a formatted string. Read-only.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const { db, actor } = await requireAccounting(context);
			const overview = await accountingOverview(db, actor);
			const money = (minor: number) => formatMinor(minor, overview.currency, "cs-CZ");
			return {
				...overview,
				receivables: money(overview.receivablesMinor),
				payables: money(overview.payablesMinor),
				overdue: money(overview.overdueMinor),
				incomeMonth: money(overview.incomeMonthMinor),
				expenseMonth: money(overview.expenseMonthMinor),
				vatMonth: money(overview.vatMonthMinor),
			};
		},
	},
	{
		name: "accounting_list_invoices",
		description:
			"List OpenAccounting invoices (issued or received), optionally filtered by direction, effective status (draft/issued/overdue/partially_paid/paid/cancelled) or a search text (number, partner, IČO). Read-only.",
		inputSchema: z.object({
			direction: z.enum(["issued", "received"]).optional(),
			status: z.enum(["draft", "issued", "overdue", "partially_paid", "paid", "cancelled"]).optional(),
			search: z.string().trim().max(120).optional(),
			limit: z.number().int().min(1).max(100).default(50),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (
			context: ToolRunContext,
			input: { direction?: string; status?: string; search?: string; limit: number },
		) => {
			const { db, actor } = await requireAccounting(context);
			const invoices = await listInvoices(db, actor, input);
			return { invoices: invoices.slice(0, input.limit).map(invoiceOut) };
		},
	},
	{
		name: "accounting_check_invoice",
		description:
			"Check one invoice's Czech náležitosti (required particulars: supplier/customer, IČO/DIČ, dates, items, bank account, variable symbol) and report errors that would block issuing plus warnings. Read-only; it changes nothing.",
		inputSchema: z.object({ invoiceId: id }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { invoiceId: string }) => {
			const { db, actor } = await requireAccounting(context);
			const invoice = await getInvoice(db, actor, input.invoiceId);
			const settings = await getAccountingSettings(db);
			const issues = checkInvoiceRequirements(invoice, settings);
			return {
				invoice: invoiceOut({ ...invoice, effectiveStatus: effectiveStatus(invoice, todayString()), outstandingMinor: outstandingMinor(invoice) }),
				errors: issues.filter((issue) => issue.severity === "error"),
				warnings: issues.filter((issue) => issue.severity === "warning"),
				canIssue: invoice.status === "draft" && !issues.some((issue) => issue.severity === "error"),
				note: "Issuing is a user action in OpenAccounting; the assistant never issues or sends an invoice.",
			};
		},
	},
	{
		name: "accounting_draft_invoice",
		description:
			"Propose an invoice as a DRAFT in OpenAccounting for the user to review. This only creates a draft concept: it never issues, sends or pays anything, and the user must open OpenAccounting to check and issue it themselves. Amounts: unitPriceMinor is the unit price in minor units (haléře) excluding VAT for a VAT payer; quantityMilli is quantity × 1000; vatRateBps is the VAT rate in basis points (2100 = 21 %, 1200 = 12 %, 0).",
		inputSchema: z.object({
			direction: z.enum(["issued", "received"]).default("issued"),
			partner: z.object({
				name: z.string().trim().min(1).max(200),
				ico: z.string().trim().max(16).optional(),
				dic: z.string().trim().max(16).optional(),
				street: z.string().trim().max(200).optional(),
				city: z.string().trim().max(100).optional(),
				zip: z.string().trim().max(12).optional(),
				email: z.string().trim().max(200).optional(),
			}),
			items: z.array(z.object({
				description: z.string().trim().min(1).max(500),
				quantityMilli: z.number().int().default(1000),
				unit: z.string().trim().max(16).default("ks"),
				unitPriceMinor: z.number().int(),
				vatRateBps: z.number().int().min(0).max(10000).default(2100),
			})).min(1).max(50),
			issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
			dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
			note: z.string().trim().max(4000).optional(),
		}),
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const { db, actor } = await requireAccounting(context);
			// createInvoiceDraft is the only creation path and always stores a
			// draft; there is no parameter here that could issue or send it.
			const invoice = await createInvoiceDraft(db, actor, input, "assistant");
			const settings = await getAccountingSettings(db);
			const issues = checkInvoiceRequirements(invoice, settings);
			return {
				draft: invoiceOut({
					...invoice,
					effectiveStatus: effectiveStatus(invoice, todayString()),
					outstandingMinor: outstandingMinor(invoice),
				}),
				errors: issues.filter((issue) => issue.severity === "error"),
				warnings: issues.filter((issue) => issue.severity === "warning"),
				note: "Draft created for the user's review. It is NOT issued or sent; the user issues it in OpenAccounting.",
			};
		},
	},
];

/** The tools, only while OpenAccounting is switched on. */
export async function accountingTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "accounting"))) return [];
	return accountingToolEntries;
}
