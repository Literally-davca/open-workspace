/*
 * OpenAccounting service: every actor-facing operation with its permission
 * check. Routes (session UI, /api/v1 API keys) and the assistant tools all
 * go through here, so the access model cannot drift between surfaces.
 *
 * Access model (fail-closed, David 2026-12-21): accounting belongs to the
 * admins plus the users an admin explicitly selected in the plugin
 * settings. Everyone else gets 403 from every operation, and the launcher /
 * apps menu / Ctrl+K / right rail never offer the app (see
 * lib/apps/availability.ts). The module toggle itself is checked by the
 * HTTP layer (and re-checked by the tools); settings stay admin-editable
 * while the module is off so it can be configured before switching it on.
 *
 * The assistant may only create DRAFT invoices through here (source
 * "assistant"); issuing, paying, cancelling and reminding are user actions
 * with no tool behind them.
 */

import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { emitAutomateModuleEvent } from "@/lib/automate/events";
import { accessLevelAtLeast, getUserModuleAccessDetailed, type ModuleAccessLevel } from "@/lib/workspace/module-access";
import {
	ACCOUNTING_LIMITS,
	buildReminderText,
	checkInvoiceRequirements,
	computeInvoiceTotals,
	DEFAULT_ACCOUNTING_SETTINGS,
	deriveIban,
	effectiveStatus,
	formatInvoiceNumber,
	isValidDateString,
	outstandingMinor,
	summarizeAccounting,
	todayString,
	validateInvoiceInput,
	validatePartnerInput,
	validateSettingsInput,
	validateTransactionInput,
	variableSymbolFromNumber,
	vatInGrossMinor,
	type AccountingOverview,
	type AccountingSettings,
	type AccountingTransaction,
	type Invoice,
	type InvoiceDirection,
	type PartnerSnapshot,
} from "./core";
import {
	ensureAccountingTables,
	type AccountingDb,
	type InvoiceRow,
	type PartnerRow,
	type TransactionRow,
} from "./store";

export class AccountingError extends Error {
	constructor(
		message: string,
		readonly status: number = 400,
	) {
		super(message);
	}
}

export type AccountingActor = { id: string; email: string; name?: string | null; role?: string | null };

const parseJson = <T>(value: string, fallback: T): T => {
	try {
		return JSON.parse(value) as T;
	} catch {
		return fallback;
	}
};

/* ---------------------------------------------------------------- settings */

export async function getAccountingSettings(db: AccountingDb): Promise<AccountingSettings> {
	await ensureAccountingTables(db);
	const row = await db
		.prepare("SELECT settings_json FROM ep_accounting_settings WHERE id = 'default' LIMIT 1")
		.first<{ settings_json: string }>()
		.catch(() => null);
	const stored = row ? parseJson<Partial<AccountingSettings>>(row.settings_json, {}) : {};
	const defaults = DEFAULT_ACCOUNTING_SETTINGS;
	return {
		...defaults,
		...stored,
		scope: { ...defaults.scope, ...stored.scope, payroll: false, inventory: false },
		issuedSeries: { ...defaults.issuedSeries, ...stored.issuedSeries },
		receivedSeries: { ...defaults.receivedSeries, ...stored.receivedSeries },
	};
}

async function saveSettings(db: AccountingDb, settings: AccountingSettings, actorId: string): Promise<void> {
	const now = Date.now();
	const existing = await db
		.prepare("SELECT id FROM ep_accounting_settings WHERE id = 'default' LIMIT 1")
		.first<{ id: string }>();
	if (existing) {
		await db
			.prepare("UPDATE ep_accounting_settings SET settings_json = ?, updated_at = ?, updated_by = ? WHERE id = 'default'")
			.bind(JSON.stringify(settings), now, actorId)
			.run();
	} else {
		await db
			.prepare("INSERT INTO ep_accounting_settings (id, settings_json, updated_at, updated_by) VALUES ('default', ?, ?, ?)")
			.bind(JSON.stringify(settings), now, actorId)
			.run();
	}
}

/** Admins always have access; other users only when an admin selected them. */
export async function hasAccountingAccess(
	db: AccountingDb,
	user: { id: string; role?: string | null },
): Promise<boolean> {
	if (user.role === "admin") return true;
	await ensureAccountingTables(db);
	const row = await db
		.prepare("SELECT user_id FROM ep_accounting_access WHERE user_id = ? LIMIT 1")
		.bind(user.id)
		.first<{ user_id: string }>()
		.catch(() => null);
	return Boolean(row);
}

/** Effective accounting level: explicit central grant wins, else legacy selected list = write. */
export async function accountingAccessLevel(
	db: AccountingDb,
	user: { id: string; role?: string | null },
): Promise<ModuleAccessLevel> {
	const central = await getUserModuleAccessDetailed(db, user, "accounting");
	if (central.explicit) return central.level;
	return (await hasAccountingAccess(db, user)) ? "write" : "none";
}

export async function requireAccountingAccess(
	db: AccountingDb,
	actor: AccountingActor,
	minLevel: Exclude<ModuleAccessLevel, "none"> = "read",
): Promise<void> {
	if (!accessLevelAtLeast(await accountingAccessLevel(db, actor), minLevel)) {
		throw new AccountingError("OpenAccounting is only for administrators and users an administrator selected", 403);
	}
}

export type AccountingUserSummary = { id: string; email: string; name: string; role: string; hasAccess: boolean };

export async function listAccountingUsers(db: AccountingDb): Promise<AccountingUserSummary[]> {
	await ensureAccountingTables(db);
	const { results } = await db
		.prepare(
			`SELECT u.id, u.email, u.name, u.role, a.user_id AS access_user_id
			 FROM users u LEFT JOIN ep_accounting_access a ON a.user_id = u.id
			 WHERE u.disabled IS NOT TRUE AND u.deleted_at IS NULL
			 ORDER BY u.name ASC, u.email ASC LIMIT 500`,
		)
		.all<{ id: string; email: string; name: string; role: string; access_user_id: string | null }>()
		.catch(() => ({ results: [] as { id: string; email: string; name: string; role: string; access_user_id: string | null }[] }));
	return (results ?? []).map((row) => ({
		id: row.id, email: row.email, name: row.name, role: row.role,
		hasAccess: row.role === "admin" || Boolean(row.access_user_id),
	}));
}

/**
 * Admin-only: replace the plugin settings and (when given) the selected-user
 * access list. Works while the module is off, so it can be set up first.
 */
export async function updateAccountingSettings(
	db: AccountingDb,
	actor: AccountingActor,
	input: unknown,
	accessUserIds?: unknown,
): Promise<{ settings: AccountingSettings; users: AccountingUserSummary[] }> {
	if (actor.role !== "admin") throw new AccountingError("Only an administrator can change accounting settings", 403);
	const checked = validateSettingsInput(input);
	if (!checked.ok) throw new AccountingError(checked.error);
	await ensureAccountingTables(db);
	await saveSettings(db, checked.value, actor.id);
	if (accessUserIds !== undefined) {
		if (!Array.isArray(accessUserIds) || accessUserIds.some((id) => typeof id !== "string")) {
			throw new AccountingError("accessUserIds must be a list of user ids");
		}
		const wanted = [...new Set(accessUserIds as string[])].slice(0, 500);
		for (const userId of wanted) {
			const user = await db
				.prepare("SELECT id FROM users WHERE id = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1")
				.bind(userId)
				.first<{ id: string }>()
				.catch(() => null);
			if (!user) throw new AccountingError("Access list names a user who is not an active workspace account");
		}
		await db.prepare("DELETE FROM ep_accounting_access").run();
		const now = Date.now();
		for (const userId of wanted) {
			await db
				.prepare("INSERT INTO ep_accounting_access (user_id, granted_by, created_at) VALUES (?, ?, ?)")
				.bind(userId, actor.id, now)
				.run();
		}
	}
	return { settings: checked.value, users: await listAccountingUsers(db) };
}

function requireScope(settings: AccountingSettings, direction: InvoiceDirection): void {
	if (direction === "issued" && !settings.scope.issuedInvoices) {
		throw new AccountingError("Issued invoices are switched off in the OpenAccounting settings", 404);
	}
	if (direction === "received" && !settings.scope.receivedInvoices) {
		throw new AccountingError("Received invoices are switched off in the OpenAccounting settings", 404);
	}
}

function requireExpensesScope(settings: AccountingSettings): void {
	if (!settings.scope.expenses) {
		throw new AccountingError("Income/expenses are switched off in the OpenAccounting settings", 404);
	}
}

/* ---------------------------------------------------------------- partners */

const toPartner = (row: PartnerRow): PartnerSnapshot & { id: string } => ({
	id: row.id,
	partnerId: row.id,
	name: row.name, ico: row.ico, dic: row.dic, street: row.street,
	city: row.city, zip: row.zip, country: row.country, email: row.email,
});

export async function listPartners(db: AccountingDb, actor: AccountingActor) {
	await requireAccountingAccess(db, actor);
	const { results } = await db
		.prepare("SELECT * FROM ep_accounting_partners ORDER BY name ASC LIMIT 500")
		.all<PartnerRow>();
	return (results ?? []).map(toPartner);
}

export async function savePartner(db: AccountingDb, actor: AccountingActor, input: unknown, id?: string) {
	await requireAccountingAccess(db, actor);
	const checked = validatePartnerInput(input);
	if (!checked.ok) throw new AccountingError(checked.error);
	const partner = checked.value;
	const now = Date.now();
	if (id) {
		const existing = await db.prepare("SELECT id FROM ep_accounting_partners WHERE id = ? LIMIT 1").bind(id).first();
		if (!existing) throw new AccountingError("Partner not found", 404);
		await db
			.prepare(
				`UPDATE ep_accounting_partners SET name = ?, ico = ?, dic = ?, street = ?, city = ?, zip = ?,
				 country = ?, email = ?, updated_at = ? WHERE id = ?`,
			)
			.bind(partner.name, partner.ico, partner.dic, partner.street, partner.city, partner.zip, partner.country, partner.email, now, id)
			.run();
		return { ...partner, id, partnerId: id };
	}
	const newPartnerId = newId("partner");
	await db
		.prepare(
			`INSERT INTO ep_accounting_partners (id, name, ico, dic, street, city, zip, country, email, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(newPartnerId, partner.name, partner.ico, partner.dic, partner.street, partner.city, partner.zip, partner.country, partner.email, now, now)
		.run();
	return { ...partner, id: newPartnerId, partnerId: newPartnerId };
}

export async function deletePartner(db: AccountingDb, actor: AccountingActor, id: string): Promise<void> {
	await requireAccountingAccess(db, actor);
	// Invoices keep their partner snapshot, so deleting a partner is safe.
	await db.prepare("DELETE FROM ep_accounting_partners WHERE id = ?").bind(id).run();
}

/* ---------------------------------------------------------------- invoices */

const toInvoice = (row: InvoiceRow): Invoice => ({
	id: row.id,
	direction: row.direction === "received" ? "received" : "issued",
	number: row.number ?? "",
	status: (["draft", "issued", "paid", "cancelled"].includes(row.status) ? row.status : "draft") as Invoice["status"],
	issueDate: row.issue_date,
	taxableDate: row.taxable_date,
	dueDate: row.due_date,
	currency: row.currency,
	partner: parseJson<PartnerSnapshot>(row.partner_json, {
		partnerId: null, name: "", ico: "", dic: "", street: "", city: "", zip: "", country: "CZ", email: "",
	}),
	items: parseJson(row.items_json, []),
	netMinor: Number(row.net_minor),
	vatMinor: Number(row.vat_minor),
	roundingMinor: Number(row.rounding_minor),
	totalMinor: Number(row.total_minor),
	vatGroups: parseJson(row.vat_groups_json, []),
	paidMinor: Number(row.paid_minor),
	paidDate: row.paid_date ?? "",
	paymentMethod: (["transfer", "cash", "card"].includes(row.payment_method) ? row.payment_method : "transfer") as Invoice["paymentMethod"],
	variableSymbol: row.variable_symbol ?? "",
	constantSymbol: row.constant_symbol ?? "",
	specificSymbol: row.specific_symbol ?? "",
	bankAccount: row.bank_account ?? "",
	iban: row.iban ?? "",
	note: row.note ?? "",
	attachmentDriveId: row.attachment_drive_id ?? "",
	attachmentName: row.attachment_name ?? "",
	reminderCount: Number(row.reminder_count ?? 0),
	lastReminderAt: row.last_reminder_at === null || row.last_reminder_at === undefined ? null : Number(row.last_reminder_at),
	source: row.source ?? "manual",
	createdBy: row.created_by ?? "",
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

async function invoiceRow(db: AccountingDb, id: string): Promise<InvoiceRow> {
	const row = await db.prepare("SELECT * FROM ep_accounting_invoices WHERE id = ? LIMIT 1").bind(id).first<InvoiceRow>();
	if (!row) throw new AccountingError("Invoice not found", 404);
	return row;
}

/** Drive attachment reference check (same rule as OpenTables attachments). */
async function resolveAttachment(
	db: AccountingDb,
	actor: AccountingActor,
	driveId: string,
): Promise<{ id: string; name: string }> {
	if (!driveId) return { id: "", name: "" };
	if (!(await isWorkspaceModuleEnabled(db, "drive"))) {
		throw new AccountingError("OpenDrive is disabled, so Drive files cannot be attached", 403);
	}
	const item = await db
		.prepare(
			`SELECT i.id, i.name FROM drive_items i
			 LEFT JOIN drive_shares s ON s.item_id = i.id AND s.user_id = ?
			 WHERE i.id = ? AND i.trashed_at IS NULL AND (i.owner_id = ? OR s.user_id IS NOT NULL)
			 LIMIT 1`,
		)
		.bind(actor.id, driveId, actor.id)
		.first<{ id: string; name: string }>()
		.catch(() => null);
	if (!item) throw new AccountingError("The attached Drive file is not accessible to you", 403);
	return item;
}

export async function listInvoices(
	db: AccountingDb,
	actor: AccountingActor,
	filters: { direction?: string; status?: string; search?: string } = {},
): Promise<(Invoice & { effectiveStatus: string; outstandingMinor: number })[]> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const { results } = await db
		.prepare("SELECT * FROM ep_accounting_invoices ORDER BY issue_date DESC, created_at DESC LIMIT ?")
		.bind(ACCOUNTING_LIMITS.listLimit)
		.all<InvoiceRow>();
	const today = todayString();
	const search = (filters.search ?? "").trim().toLowerCase();
	return (results ?? [])
		.map(toInvoice)
		.filter((invoice) => (invoice.direction === "issued" ? settings.scope.issuedInvoices : settings.scope.receivedInvoices))
		.filter((invoice) => !filters.direction || invoice.direction === filters.direction)
		.filter((invoice) => !filters.status || effectiveStatus(invoice, today) === filters.status)
		.filter((invoice) =>
			!search ||
			invoice.number.toLowerCase().includes(search) ||
			invoice.partner.name.toLowerCase().includes(search) ||
			invoice.partner.ico.includes(search),
		)
		.map((invoice) => ({
			...invoice,
			effectiveStatus: effectiveStatus(invoice, today),
			outstandingMinor: outstandingMinor(invoice),
		}));
}

export async function getInvoice(db: AccountingDb, actor: AccountingActor, id: string) {
	await requireAccountingAccess(db, actor);
	const invoice = toInvoice(await invoiceRow(db, id));
	const settings = await getAccountingSettings(db);
	requireScope(settings, invoice.direction);
	const today = todayString();
	return {
		...invoice,
		effectiveStatus: effectiveStatus(invoice, today),
		outstandingMinor: outstandingMinor(invoice),
		requirements: checkInvoiceRequirements(invoice, settings),
	};
}

/**
 * Create a DRAFT invoice. This is the only invoice-creating path, and the
 * assistant tool uses it too — a draft is never issued, sent or paid here.
 */
export async function createInvoiceDraft(
	db: AccountingDb,
	actor: AccountingActor,
	input: unknown,
	source: "manual" | "assistant" = "manual",
): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const checked = validateInvoiceInput(input, { issueDate: todayString(), dueDays: settings.defaultDueDays });
	if (!checked.ok) throw new AccountingError(checked.error);
	const value = checked.value;
	requireScope(settings, value.direction);
	const totals = computeInvoiceTotals(value.items, {
		vatPayer: settings.vatPayer,
		roundTotalToWhole: settings.roundTotalToWhole,
	});
	const attachment = await resolveAttachment(db, actor, value.attachmentDriveId);
	const now = Date.now();
	const id = newId("inv");
	try {
		await db
			.prepare(
				`INSERT INTO ep_accounting_invoices (
					id, direction, number, status, issue_date, taxable_date, due_date, currency,
					partner_json, items_json, vat_groups_json, net_minor, vat_minor, rounding_minor, total_minor,
					paid_minor, paid_date, payment_method, variable_symbol, constant_symbol, specific_symbol,
					bank_account, iban, note, attachment_drive_id, attachment_name,
					reminder_count, last_reminder_at, source, created_by, created_at, updated_at
				) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?)`,
			)
			.bind(
				id, value.direction, value.number || null, value.issueDate, value.taxableDate, value.dueDate,
				settings.currency, JSON.stringify(value.partner), JSON.stringify(totals.lines.map(({ description, quantityMilli, unit, unitPriceMinor, vatRateBps }) => ({ description, quantityMilli, unit, unitPriceMinor, vatRateBps }))),
				JSON.stringify(totals.vatGroups), totals.netMinor, totals.vatMinor, totals.roundingMinor, totals.totalMinor,
				value.paymentMethod, value.variableSymbol || (value.number ? variableSymbolFromNumber(value.number) : ""),
				value.constantSymbol, value.specificSymbol,
				value.direction === "issued" ? settings.bankAccount : "",
				value.direction === "issued" ? deriveIban(settings) : "",
				value.note, attachment.id, attachment.name, source, actor.id, now, now,
			)
			.run();
	} catch (error) {
		if (String(error).toLowerCase().includes("unique")) {
			throw new AccountingError(`Invoice number ${value.number} already exists for ${value.direction} invoices`, 409);
		}
		throw error;
	}
	return toInvoice(await invoiceRow(db, id));
}

export async function updateInvoice(db: AccountingDb, actor: AccountingActor, id: string, input: unknown): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const current = toInvoice(await invoiceRow(db, id));
	requireScope(settings, current.direction);
	if (current.status !== "draft") {
		// An issued tax document is immutable except for the note/attachment.
		const raw = (input ?? {}) as Record<string, unknown>;
		const attachment = typeof raw.attachmentDriveId === "string"
			? await resolveAttachment(db, actor, raw.attachmentDriveId)
			: { id: current.attachmentDriveId, name: current.attachmentName };
		await db
			.prepare("UPDATE ep_accounting_invoices SET note = ?, attachment_drive_id = ?, attachment_name = ?, updated_at = ? WHERE id = ?")
			.bind(
				typeof raw.note === "string" ? raw.note.slice(0, 4000) : current.note,
				attachment.id, attachment.name, Date.now(), id,
			)
			.run();
		return toInvoice(await invoiceRow(db, id));
	}
	const checked = validateInvoiceInput(
		{ ...(input as Record<string, unknown>), direction: current.direction },
		{ issueDate: current.issueDate, dueDays: settings.defaultDueDays },
	);
	if (!checked.ok) throw new AccountingError(checked.error);
	const value = checked.value;
	const totals = computeInvoiceTotals(value.items, {
		vatPayer: settings.vatPayer,
		roundTotalToWhole: settings.roundTotalToWhole,
	});
	const attachment = await resolveAttachment(db, actor, value.attachmentDriveId);
	try {
		await db
			.prepare(
				`UPDATE ep_accounting_invoices SET number = ?, issue_date = ?, taxable_date = ?, due_date = ?,
				 partner_json = ?, items_json = ?, vat_groups_json = ?, net_minor = ?, vat_minor = ?,
				 rounding_minor = ?, total_minor = ?, payment_method = ?, variable_symbol = ?,
				 constant_symbol = ?, specific_symbol = ?, bank_account = ?, iban = ?, note = ?,
				 attachment_drive_id = ?, attachment_name = ?, updated_at = ? WHERE id = ? AND status = 'draft'`,
			)
			.bind(
				value.number || null, value.issueDate, value.taxableDate, value.dueDate,
				JSON.stringify(value.partner),
				JSON.stringify(totals.lines.map(({ description, quantityMilli, unit, unitPriceMinor, vatRateBps }) => ({ description, quantityMilli, unit, unitPriceMinor, vatRateBps }))),
				JSON.stringify(totals.vatGroups), totals.netMinor, totals.vatMinor, totals.roundingMinor, totals.totalMinor,
				value.paymentMethod, value.variableSymbol || (value.number ? variableSymbolFromNumber(value.number) : ""),
				value.constantSymbol, value.specificSymbol,
				value.direction === "issued" ? settings.bankAccount : "",
				value.direction === "issued" ? deriveIban(settings) : "",
				value.note, attachment.id, attachment.name, Date.now(), id,
			)
			.run();
	} catch (error) {
		if (String(error).toLowerCase().includes("unique")) {
			throw new AccountingError(`Invoice number ${value.number} already exists for ${value.direction} invoices`, 409);
		}
		throw error;
	}
	return toInvoice(await invoiceRow(db, id));
}

export async function deleteInvoiceDraft(db: AccountingDb, actor: AccountingActor, id: string): Promise<void> {
	await requireAccountingAccess(db, actor);
	const current = toInvoice(await invoiceRow(db, id));
	if (current.status !== "draft") {
		throw new AccountingError("Only a draft can be deleted; cancel an issued invoice instead", 409);
	}
	await db.prepare("DELETE FROM ep_accounting_invoices WHERE id = ? AND status = 'draft'").bind(id).run();
}

/**
 * Issue a draft (user action only — no assistant tool calls this). Assigns
 * the next number from the series when the draft has none, snapshots the
 * bank details, and refuses while a required náležitost is missing.
 */
export async function issueInvoice(db: AccountingDb, actor: AccountingActor, id: string): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const current = toInvoice(await invoiceRow(db, id));
	requireScope(settings, current.direction);
	if (current.status !== "draft") throw new AccountingError("Only a draft can be issued", 409);

	const series = current.direction === "issued" ? settings.issuedSeries : settings.receivedSeries;
	let number = current.number;
	let sequence = series.nextNumber;
	if (!number) {
		for (let attempt = 0; attempt < 1000; attempt += 1) {
			const candidate = formatInvoiceNumber(series, sequence, current.issueDate);
			const taken = await db
				.prepare("SELECT id FROM ep_accounting_invoices WHERE direction = ? AND number = ? LIMIT 1")
				.bind(current.direction, candidate)
				.first<{ id: string }>();
			if (!taken) {
				number = candidate;
				break;
			}
			sequence += 1;
		}
		if (!number) throw new AccountingError("Could not assign an invoice number from the series", 409);
	}

	const candidate: Invoice = {
		...current,
		number,
		variableSymbol: current.variableSymbol || variableSymbolFromNumber(number),
		bankAccount: current.direction === "issued" ? settings.bankAccount : current.bankAccount,
		iban: current.direction === "issued" ? deriveIban(settings) : current.iban,
	};
	const errors = checkInvoiceRequirements(candidate, settings).filter((issue) => issue.severity === "error");
	if (errors.length > 0) {
		throw new AccountingError(`Invoice cannot be issued: ${errors.map((issue) => issue.message).join("; ")}`, 422);
	}
	try {
		await db
			.prepare(
				`UPDATE ep_accounting_invoices SET status = 'issued', number = ?, variable_symbol = ?,
				 bank_account = ?, iban = ?, updated_at = ? WHERE id = ? AND status = 'draft'`,
			)
			.bind(number, candidate.variableSymbol, candidate.bankAccount, candidate.iban, Date.now(), id)
			.run();
	} catch (error) {
		if (String(error).toLowerCase().includes("unique")) {
			throw new AccountingError(`Invoice number ${number} already exists`, 409);
		}
		throw error;
	}
	const issued = toInvoice(await invoiceRow(db, id));
	await emitAutomateModuleEvent(db, {
		triggerType: "accounting_event",
		event: "invoice_issued",
		dedupeKey: `accounting:invoice_issued:${id}`,
		payload: {
			event: "invoice_issued", invoiceId: id, number: issued.number, status: issued.status,
			direction: issued.direction, totalMinor: issued.totalMinor, currency: issued.currency,
			dueDate: issued.dueDate, partnerName: issued.partner.name,
		},
		artifactKind: "accounting_invoice",
		artifactRefId: id,
	});
	if (!current.number) {
		// Advance the series past the number just handed out.
		const next = { ...settings };
		if (current.direction === "issued") next.issuedSeries = { ...series, nextNumber: sequence + 1 };
		else next.receivedSeries = { ...series, nextNumber: sequence + 1 };
		await saveSettings(db, next, actor.id);
	}
	return toInvoice(await invoiceRow(db, id));
}

export async function cancelInvoice(db: AccountingDb, actor: AccountingActor, id: string): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const current = toInvoice(await invoiceRow(db, id));
	if (current.status === "paid") throw new AccountingError("A paid invoice cannot be cancelled; reopen it first", 409);
	if (current.paidMinor > 0) throw new AccountingError("A partially paid invoice cannot be cancelled; reopen it first", 409);
	if (current.status === "cancelled") return current;
	await db
		.prepare("UPDATE ep_accounting_invoices SET status = 'cancelled', updated_at = ? WHERE id = ?")
		.bind(Date.now(), id)
		.run();
	return toInvoice(await invoiceRow(db, id));
}

/** Keep the linked cashflow transaction in step with what was actually paid. */
async function syncInvoiceTransaction(db: AccountingDb, actor: AccountingActor, invoice: Invoice, settings: AccountingSettings): Promise<void> {
	if (!settings.scope.expenses) return;
	const existing = await db
		.prepare("SELECT id FROM ep_accounting_transactions WHERE invoice_id = ? LIMIT 1")
		.bind(invoice.id)
		.first<{ id: string }>();
	if (invoice.paidMinor <= 0) {
		if (existing) await db.prepare("DELETE FROM ep_accounting_transactions WHERE invoice_id = ?").bind(invoice.id).run();
		return;
	}
	const kind = invoice.direction === "issued" ? "income" : "expense";
	const description = `${invoice.direction === "issued" ? "Úhrada faktury" : "Úhrada přijaté faktury"} ${invoice.number}`.trim();
	const now = Date.now();
	if (existing) {
		await db
			.prepare("UPDATE ep_accounting_transactions SET kind = ?, date = ?, description = ?, amount_minor = ?, partner_name = ?, updated_at = ? WHERE id = ?")
			.bind(kind, invoice.paidDate || todayString(), description, invoice.paidMinor, invoice.partner.name, now, existing.id)
			.run();
	} else {
		await db
			.prepare(
				`INSERT INTO ep_accounting_transactions (
					id, kind, date, description, category, amount_minor, vat_rate_bps, vat_minor,
					partner_name, invoice_id, attachment_drive_id, attachment_name, created_by, created_at, updated_at
				) VALUES (?, ?, ?, ?, 'invoice', ?, NULL, 0, ?, ?, '', '', ?, ?, ?)`,
			)
			.bind(newId("tx"), kind, invoice.paidDate || todayString(), description, invoice.paidMinor, invoice.partner.name, invoice.id, actor.id, now, now)
			.run();
	}
}

export async function recordInvoicePayment(
	db: AccountingDb,
	actor: AccountingActor,
	id: string,
	input: { amountMinor?: unknown; date?: unknown } = {},
): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const current = toInvoice(await invoiceRow(db, id));
	requireScope(settings, current.direction);
	if (current.status !== "issued") throw new AccountingError("Only an issued invoice can be paid", 409);
	const outstanding = outstandingMinor(current);
	const amountMinor = input.amountMinor === undefined || input.amountMinor === null
		? outstanding
		: Number(input.amountMinor);
	if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new AccountingError("Payment amount must be positive");
	if (amountMinor > outstanding) throw new AccountingError("Payment exceeds the outstanding amount");
	const date = isValidDateString(input.date) ? input.date : todayString();
	const paidMinor = current.paidMinor + amountMinor;
	const status = paidMinor >= current.totalMinor && current.totalMinor > 0 ? "paid" : "issued";
	await db
		.prepare("UPDATE ep_accounting_invoices SET paid_minor = ?, paid_date = ?, status = ?, updated_at = ? WHERE id = ?")
		.bind(paidMinor, date, status, Date.now(), id)
		.run();
	const updated = toInvoice(await invoiceRow(db, id));
	await syncInvoiceTransaction(db, actor, updated, settings);
	if (updated.status === "paid") {
		await emitAutomateModuleEvent(db, {
			triggerType: "accounting_event",
			event: "invoice_paid",
			dedupeKey: `accounting:invoice_paid:${id}:${updated.paidMinor}`,
			payload: {
				event: "invoice_paid", invoiceId: id, number: updated.number, status: updated.status,
				direction: updated.direction, totalMinor: updated.totalMinor, currency: updated.currency,
				dueDate: updated.dueDate, partnerName: updated.partner.name,
			},
			artifactKind: "accounting_invoice",
			artifactRefId: id,
		});
	}
	return updated;
}

/** Undo payments: back to issued/unpaid, linked cashflow row removed. */
export async function reopenInvoice(db: AccountingDb, actor: AccountingActor, id: string): Promise<Invoice> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const current = toInvoice(await invoiceRow(db, id));
	if (current.status !== "paid" && current.paidMinor === 0) {
		throw new AccountingError("This invoice has no payment to undo", 409);
	}
	await db
		.prepare("UPDATE ep_accounting_invoices SET paid_minor = 0, paid_date = '', status = 'issued', updated_at = ? WHERE id = ?")
		.bind(Date.now(), id)
		.run();
	const updated = toInvoice(await invoiceRow(db, id));
	await syncInvoiceTransaction(db, actor, updated, settings);
	return updated;
}

/**
 * Manual reminder: records that a reminder was prepared and returns its
 * text. Nothing is sent — the user sends it themselves.
 */
export async function remindInvoice(
	db: AccountingDb,
	actor: AccountingActor,
	id: string,
	locale: "cs" | "en" = "cs",
): Promise<{ invoice: Invoice; text: string; partnerEmail: string }> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const current = toInvoice(await invoiceRow(db, id));
	if (current.direction !== "issued" || current.status !== "issued" || outstandingMinor(current) <= 0) {
		throw new AccountingError("Reminders are for issued, unpaid invoices", 409);
	}
	await db
		.prepare("UPDATE ep_accounting_invoices SET reminder_count = reminder_count + 1, last_reminder_at = ?, updated_at = ? WHERE id = ?")
		.bind(Date.now(), Date.now(), id)
		.run();
	const updated = toInvoice(await invoiceRow(db, id));
	return {
		invoice: updated,
		text: buildReminderText(updated, settings, todayString(), locale),
		partnerEmail: updated.partner.email,
	};
}

/* ------------------------------------------------------------ transactions */

const toTransaction = (row: TransactionRow): AccountingTransaction => ({
	id: row.id,
	kind: row.kind === "income" ? "income" : "expense",
	date: row.date,
	description: row.description,
	category: row.category ?? "",
	amountMinor: Number(row.amount_minor),
	vatRateBps: row.vat_rate_bps === null || row.vat_rate_bps === undefined ? null : Number(row.vat_rate_bps),
	vatMinor: Number(row.vat_minor ?? 0),
	partnerName: row.partner_name ?? "",
	invoiceId: row.invoice_id ?? null,
	attachmentDriveId: row.attachment_drive_id ?? "",
	attachmentName: row.attachment_name ?? "",
	createdBy: row.created_by ?? "",
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

export async function listTransactions(
	db: AccountingDb,
	actor: AccountingActor,
	filters: { kind?: string; search?: string } = {},
): Promise<AccountingTransaction[]> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	requireExpensesScope(settings);
	const { results } = await db
		.prepare("SELECT * FROM ep_accounting_transactions ORDER BY date DESC, created_at DESC LIMIT ?")
		.bind(ACCOUNTING_LIMITS.listLimit)
		.all<TransactionRow>();
	const search = (filters.search ?? "").trim().toLowerCase();
	return (results ?? [])
		.map(toTransaction)
		.filter((tx) => !filters.kind || tx.kind === filters.kind)
		.filter((tx) =>
			!search ||
			tx.description.toLowerCase().includes(search) ||
			tx.category.toLowerCase().includes(search) ||
			tx.partnerName.toLowerCase().includes(search),
		);
}

export async function saveTransaction(
	db: AccountingDb,
	actor: AccountingActor,
	input: unknown,
	id?: string,
): Promise<AccountingTransaction> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	requireExpensesScope(settings);
	const checked = validateTransactionInput(input);
	if (!checked.ok) throw new AccountingError(checked.error);
	const value = checked.value;
	const attachment = await resolveAttachment(db, actor, value.attachmentDriveId);
	const vatMinor = value.vatRateBps === null ? 0 : vatInGrossMinor(value.amountMinor, value.vatRateBps);
	const now = Date.now();
	if (id) {
		const row = await db
			.prepare("SELECT * FROM ep_accounting_transactions WHERE id = ? LIMIT 1")
			.bind(id)
			.first<TransactionRow>();
		if (!row) throw new AccountingError("Transaction not found", 404);
		if (row.invoice_id) {
			throw new AccountingError("This row came from an invoice payment; change it on the invoice", 409);
		}
		await db
			.prepare(
				`UPDATE ep_accounting_transactions SET kind = ?, date = ?, description = ?, category = ?,
				 amount_minor = ?, vat_rate_bps = ?, vat_minor = ?, partner_name = ?,
				 attachment_drive_id = ?, attachment_name = ?, updated_at = ? WHERE id = ?`,
			)
			.bind(value.kind, value.date, value.description, value.category, value.amountMinor, value.vatRateBps, vatMinor, value.partnerName, attachment.id, attachment.name, now, id)
			.run();
		const updated = await db.prepare("SELECT * FROM ep_accounting_transactions WHERE id = ? LIMIT 1").bind(id).first<TransactionRow>();
		return toTransaction(updated as TransactionRow);
	}
	const txId = newId("tx");
	await db
		.prepare(
			`INSERT INTO ep_accounting_transactions (
				id, kind, date, description, category, amount_minor, vat_rate_bps, vat_minor,
				partner_name, invoice_id, attachment_drive_id, attachment_name, created_by, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
		)
		.bind(txId, value.kind, value.date, value.description, value.category, value.amountMinor, value.vatRateBps, vatMinor, value.partnerName, attachment.id, attachment.name, actor.id, now, now)
		.run();
	const row = await db.prepare("SELECT * FROM ep_accounting_transactions WHERE id = ? LIMIT 1").bind(txId).first<TransactionRow>();
	return toTransaction(row as TransactionRow);
}

export async function deleteTransaction(db: AccountingDb, actor: AccountingActor, id: string): Promise<void> {
	await requireAccountingAccess(db, actor);
	const row = await db
		.prepare("SELECT invoice_id FROM ep_accounting_transactions WHERE id = ? LIMIT 1")
		.bind(id)
		.first<{ invoice_id: string | null }>();
	if (!row) throw new AccountingError("Transaction not found", 404);
	if (row.invoice_id) throw new AccountingError("This row came from an invoice payment; reopen the invoice instead", 409);
	await db.prepare("DELETE FROM ep_accounting_transactions WHERE id = ?").bind(id).run();
}

/* ---------------------------------------------------------------- overview */

export async function accountingOverview(db: AccountingDb, actor: AccountingActor): Promise<AccountingOverview> {
	await requireAccountingAccess(db, actor);
	const settings = await getAccountingSettings(db);
	const [invoiceRows, txRows] = await Promise.all([
		db.prepare("SELECT * FROM ep_accounting_invoices LIMIT 5000").all<InvoiceRow>(),
		db.prepare("SELECT * FROM ep_accounting_transactions LIMIT 5000").all<TransactionRow>(),
	]);
	const invoices = (invoiceRows.results ?? [])
		.map(toInvoice)
		.filter((invoice) => (invoice.direction === "issued" ? settings.scope.issuedInvoices : settings.scope.receivedInvoices));
	const transactions = settings.scope.expenses ? (txRows.results ?? []).map(toTransaction) : [];
	return summarizeAccounting(invoices, transactions, todayString(), settings.currency);
}

/** Drive files the actor may attach (own + shared), for the picker. */
export async function listAttachableDriveFiles(db: AccountingDb, actor: AccountingActor, query = "") {
	await requireAccountingAccess(db, actor);
	await ensureAccountingTables(db);
	if (!(await isWorkspaceModuleEnabled(db, "drive"))) {
		throw new AccountingError("OpenDrive is disabled", 403);
	}
	const like = `%${query.trim().toLowerCase()}%`;
	const { results } = await db
		.prepare(
			`SELECT DISTINCT i.id, i.name, i.kind, i.content_type FROM drive_items i
			 LEFT JOIN drive_shares s ON s.item_id = i.id AND s.user_id = ?
			 WHERE i.trashed_at IS NULL AND i.kind != 'folder'
			   AND (i.owner_id = ? OR s.user_id IS NOT NULL)
			   AND (? = '%%' OR lower(i.name) LIKE ?)
			 ORDER BY i.name ASC LIMIT 100`,
		)
		.bind(actor.id, actor.id, like, like)
		.all<{ id: string; name: string; kind: string; content_type: string }>()
		.catch(() => ({ results: [] as { id: string; name: string; kind: string; content_type: string }[] }));
	return (results ?? []).map((row) => ({ id: row.id, name: row.name, kind: row.kind, contentType: row.content_type }));
}
