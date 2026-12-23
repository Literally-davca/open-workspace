import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-accounting-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/accounting/core.ts"),
		i18n: join(root, "src/lib/accounting/i18n.ts"),
		service: join(root, "src/lib/accounting/service.ts"),
		availability: join(root, "src/lib/apps/availability-utils.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);
const service = await import(pathToFileURL(join(dir, "service.mjs")).href);
const availability = await import(pathToFileURL(join(dir, "availability.mjs")).href);

const item = (description, quantityMilli, unitPriceMinor, vatRateBps) => ({
	description, quantityMilli, unit: "ks", unitPriceMinor, vatRateBps,
});

/* ------------------------------------------------------------------- money */

test("money parses to exact minor units, never floats", () => {
	assert.equal(core.parseMoneyToMinor("1 234,56"), 123456);
	assert.equal(core.parseMoneyToMinor("1234.56"), 123456);
	assert.equal(core.parseMoneyToMinor("-50"), -5000);
	assert.equal(core.parseMoneyToMinor("0,1"), 10);
	assert.equal(core.parseMoneyToMinor("1,234"), null); // 3 decimals refused
	assert.equal(core.parseMoneyToMinor("abc"), null);
	assert.equal(core.parseMoneyToMinor(12.5), null); // bare numbers are ambiguous
	assert.equal(core.minorToDecimalString(123456), "1234.56");
	assert.equal(core.minorToDecimalString(-5), "-0.05");
	assert.equal(core.parseQuantityToMilli("1,5"), 1500);
	assert.equal(core.parseQuantityToMilli("2"), 2000);
	assert.equal(core.formatQuantityMilli(1500), "1.5");
	assert.equal(core.parseVatRateToBps("21"), 2100);
	assert.equal(core.parseVatRateToBps("12,5"), 1250);
	assert.equal(core.formatVatRateBps(2100), "21");
});

test("VAT totals: per-rate groups, line allocation sums exactly, non-payer has no VAT", () => {
	const totals = core.computeInvoiceTotals(
		[item("Work", 2000, 100000, 2100), item("Book", 1000, 50000, 1200), item("Free", 1000, 10000, 0)],
		{ vatPayer: true },
	);
	assert.equal(totals.netMinor, 260000);
	assert.equal(totals.vatMinor, 42000 + 6000);
	assert.equal(totals.totalMinor, 308000);
	assert.deepEqual(
		totals.vatGroups.map((group) => [group.vatRateBps, group.netMinor, group.vatMinor]),
		[[2100, 200000, 42000], [1200, 50000, 6000], [0, 10000, 0]],
	);

	// Three 1-haléř lines at 21 %: group VAT is round(3 × 0.21) = 1 and the
	// allocated line VATs must sum to exactly that 1.
	const tiny = core.computeInvoiceTotals(
		[item("a", 1000, 1, 2100), item("b", 1000, 1, 2100), item("c", 1000, 1, 2100)],
		{ vatPayer: true },
	);
	assert.equal(tiny.vatMinor, 1);
	assert.equal(tiny.lines.reduce((sum, line) => sum + line.vatMinor, 0), 1);

	// Half-up quantity rounding: 1.5 × 3.33 = 4.995 → 500 minor.
	const qty = core.computeInvoiceTotals([item("x", 1500, 333, 0)], { vatPayer: true });
	assert.equal(qty.netMinor, 500);

	// Non-VAT-payer: rates forced to 0, price is final.
	const noVat = core.computeInvoiceTotals([item("Work", 1000, 121000, 2100)], { vatPayer: false });
	assert.equal(noVat.vatMinor, 0);
	assert.equal(noVat.totalMinor, 121000);
	assert.equal(noVat.lines[0].vatRateBps, 0);

	// Whole-unit rounding (haléřové vyrovnání).
	const rounded = core.computeInvoiceTotals([item("x", 1000, 100050, 0)], {
		vatPayer: false, roundTotalToWhole: true,
	});
	assert.equal(rounded.roundingMinor, 50);
	assert.equal(rounded.totalMinor, 100100);

	// Credit note (negative price) stays exact.
	const credit = core.computeInvoiceTotals([item("Credit", 1000, -100000, 2100)], { vatPayer: true });
	assert.equal(credit.vatMinor, -21000);
	assert.equal(credit.totalMinor, -121000);
});

test("Czech identifiers: IČO, DIČ, IBAN, bank account → IBAN", () => {
	assert.equal(core.isValidIco("12345679"), true);
	assert.equal(core.isValidIco("12345678"), false);
	assert.equal(core.isValidIco("123"), false);
	assert.equal(core.isValidDic("CZ12345679"), true);
	assert.equal(core.isValidDic("CZ123"), false);
	assert.equal(core.isValidIban("CZ65 0800 0000 1920 0014 5399"), true);
	assert.equal(core.isValidIban("CZ65 0800 0000 1920 0014 5398"), false);
	const account = core.parseCzBankAccount("19-2000145399/0800");
	assert.deepEqual(account, { prefix: "19", account: "2000145399", bankCode: "0800" });
	assert.equal(core.czAccountToIban(account), "CZ6508000000192000145399");
	assert.equal(core.parseCzBankAccount("19-2000145398/0800"), null);
	assert.equal(core.deriveIban({ iban: "", bankAccount: "19-2000145399/0800" }), "CZ6508000000192000145399");
	assert.equal(core.variableSymbolFromNumber("FV20260001"), "20260001");
	assert.equal(
		core.formatInvoiceNumber({ prefix: "FV", padding: 4, includeYear: true, nextNumber: 1 }, 7, "2026-12-21"),
		"FV20260007",
	);
});

test("SPAYD QR payment string", () => {
	const spayd = core.buildSpayd({
		iban: "CZ6508000000192000145399",
		amountMinor: 308000,
		currency: "CZK",
		variableSymbol: "20260001",
		dueDate: "2027-01-04",
		message: "Faktura FV20260001",
	});
	assert.equal(
		spayd,
		"SPD*1.0*ACC:CZ6508000000192000145399*AM:3080.00*CC:CZK*X-VS:20260001*DT:20270104*MSG:Faktura FV20260001",
	);
	assert.equal(core.buildSpayd({ iban: "nope", amountMinor: 100, currency: "CZK" }), null);
	assert.equal(core.buildSpayd({ iban: "CZ6508000000192000145399", amountMinor: 0, currency: "CZK" }), null);
});

const SETTINGS = {
	...core.DEFAULT_ACCOUNTING_SETTINGS,
	subjectType: "company",
	vatPayer: true,
	name: "Moje firma s.r.o.",
	ico: "12345679",
	dic: "CZ12345679",
	street: "Hlavní 1",
	city: "Praha",
	zip: "110 00",
	bankAccount: "19-2000145399/0800",
	iban: "CZ6508000000192000145399",
};

function sampleInvoice(overrides = {}) {
	const items = [item("Práce <b>&</b>", 2000, 100000, 2100)];
	const totals = core.computeInvoiceTotals(items, { vatPayer: true });
	return {
		id: "inv_1", direction: "issued", number: "FV20260001", status: "issued",
		issueDate: "2026-12-21", taxableDate: "2026-12-21", dueDate: "2027-01-04", currency: "CZK",
		partner: { partnerId: null, name: "Odběratel a.s.", ico: "12345679", dic: "CZ12345679", street: "Vedlejší 2", city: "Brno", zip: "602 00", country: "CZ", email: "" },
		items, netMinor: totals.netMinor, vatMinor: totals.vatMinor, roundingMinor: 0,
		totalMinor: totals.totalMinor, vatGroups: totals.vatGroups, paidMinor: 0, paidDate: "",
		paymentMethod: "transfer", variableSymbol: "20260001", constantSymbol: "", specificSymbol: "",
		bankAccount: "19-2000145399/0800", iban: "CZ6508000000192000145399", note: "",
		attachmentDriveId: "", attachmentName: "", reminderCount: 0, lastReminderAt: null,
		source: "manual", createdBy: "u1", createdAt: 1, updatedAt: 1,
		...overrides,
	};
}

test("ISDOC export carries parties, tax subtotals and exact amounts", () => {
	const xml = core.buildIsdoc(sampleInvoice(), SETTINGS);
	assert.match(xml, /<Invoice xmlns="http:\/\/isdoc\.cz\/namespace\/2013" version="6\.0\.1">/);
	assert.match(xml, /<ID>FV20260001<\/ID>/);
	assert.match(xml, /<VATApplicable>true<\/VATApplicable>/);
	assert.match(xml, /<AccountingSupplierParty><Party>.*Moje firma s\.r\.o\./s);
	assert.match(xml, /<AccountingCustomerParty><Party>.*Odběratel a\.s\./s);
	assert.match(xml, /<CompanyID>CZ12345679<\/CompanyID>/);
	assert.match(xml, /<TaxableAmount>2000\.00<\/TaxableAmount>/);
	assert.match(xml, /<TaxAmount>420\.00<\/TaxAmount>/);
	assert.match(xml, /<PayableAmount>2420\.00<\/PayableAmount>/);
	assert.match(xml, /<Percent>21<\/Percent>/);
	assert.match(xml, /<VariableSymbol>20260001<\/VariableSymbol>/);
	assert.match(xml, /<IBAN>CZ6508000000192000145399<\/IBAN>/);
	// Item text is XML-escaped, never raw markup.
	assert.match(xml, /Práce &lt;b&gt;&amp;&lt;\/b&gt;/);
	assert.doesNotMatch(xml, /Práce <b>/);
	// Received direction swaps supplier/customer.
	const received = core.buildIsdoc(sampleInvoice({ direction: "received" }), SETTINGS);
	assert.match(received, /<AccountingSupplierParty><Party>.*Odběratel a\.s\./s);
});

test("CSV export: BOM, semicolons, quoting, decimal amounts", () => {
	const csv = core.invoicesToCsv([sampleInvoice({ partner: { ...sampleInvoice().partner, name: 'A; "B"' } })], "2026-12-21");
	assert.ok(csv.startsWith("﻿direction;number;status;"));
	assert.match(csv, /"A; ""B"""/);
	assert.match(csv, /2420\.00/);
	const txCsv = core.transactionsToCsv([{
		id: "tx1", kind: "expense", date: "2026-12-01", description: "Nákup", category: "materiál",
		amountMinor: 121000, vatRateBps: 2100, vatMinor: 21000, partnerName: "", invoiceId: null,
		attachmentDriveId: "", attachmentName: "", createdBy: "u1", createdAt: 1, updatedAt: 1,
	}]);
	assert.match(txCsv, /2026-12-01;expense;Nákup;materiál;;1210\.00;21;210\.00;/);
});

test("náležitosti check blocks missing DIČ/bank, warns on the rest", () => {
	const ok = core.checkInvoiceRequirements(sampleInvoice(), SETTINGS);
	assert.deepEqual(ok, []);
	const noDic = core.checkInvoiceRequirements(sampleInvoice(), { ...SETTINGS, dic: "" });
	assert.ok(noDic.some((issue) => issue.code === "supplier_dic" && issue.severity === "error"));
	const noBank = core.checkInvoiceRequirements(
		sampleInvoice({ bankAccount: "", iban: "" }),
		{ ...SETTINGS, bankAccount: "", iban: "" },
	);
	assert.ok(noBank.some((issue) => issue.code === "bank_account" && issue.severity === "error"));
	const draft = core.checkInvoiceRequirements(sampleInvoice({ number: "" }), SETTINGS);
	assert.ok(draft.some((issue) => issue.code === "number" && issue.severity === "warning"));
});

test("effective status, overview summary, settings validation", () => {
	assert.equal(core.effectiveStatus(sampleInvoice(), "2026-12-21"), "issued");
	assert.equal(core.effectiveStatus(sampleInvoice(), "2027-01-05"), "overdue");
	assert.equal(core.effectiveStatus(sampleInvoice({ paidMinor: 100 }), "2026-12-21"), "partially_paid");
	assert.equal(core.effectiveStatus(sampleInvoice({ status: "paid", paidMinor: 242000 }), "2027-02-01"), "paid");

	const overview = core.summarizeAccounting(
		[sampleInvoice(), sampleInvoice({ id: "inv_2", direction: "received", totalMinor: 121000, vatMinor: 21000, netMinor: 100000 })],
		[{ id: "t", kind: "income", date: "2026-12-10", description: "x", category: "", amountMinor: 50000, vatRateBps: null, vatMinor: 0, partnerName: "", invoiceId: null, attachmentDriveId: "", attachmentName: "", createdBy: "u1", createdAt: 1, updatedAt: 1 }],
		"2026-12-21",
		"CZK",
	);
	assert.equal(overview.receivablesMinor, 242000);
	assert.equal(overview.payablesMinor, 121000);
	assert.equal(overview.incomeMonthMinor, 50000);
	assert.equal(overview.vatMonthMinor, 42000 - 21000);

	// Payroll/inventory can never be switched on through validation.
	const checked = core.validateSettingsInput({
		...SETTINGS,
		scope: { issuedInvoices: true, receivedInvoices: true, expenses: true, payroll: true, inventory: true },
	});
	assert.equal(checked.ok, true);
	assert.equal(checked.value.scope.payroll, false);
	assert.equal(checked.value.scope.inventory, false);
	assert.equal(core.validateSettingsInput({ ...SETTINGS, ico: "12345678" }).ok, false);
	assert.equal(core.validateSettingsInput({ ...SETTINGS, bankAccount: "1/2" }).ok, false);
	assert.equal(core.validateSettingsInput({ ...SETTINGS, iban: "CZ123" }).ok, false);
});

test("i18n has the same keys in EN and CS", () => {
	assert.deepEqual(Object.keys(i18n.ACCOUNTING_STRINGS.cs).sort(), Object.keys(i18n.ACCOUNTING_STRINGS.en).sort());
	assert.equal(i18n.accountingText("cs", "accounting.tab.issued"), "Vydané faktury");
	assert.equal(i18n.accountingText("en", "accounting.overview.count", { count: 3 }), "3 invoices");
});

test("visibleApps offers accounting only to admins and selected users", () => {
	const ids = (account) => availability.visibleApps([], new Set(), new Map(), account).map((app) => app.id);
	assert.ok(!ids({}).includes("app-accounting"));
	assert.ok(!ids({ role: "user" }).includes("app-accounting"));
	assert.ok(ids({ role: "admin" }).includes("app-accounting"));
	assert.ok(ids({ role: "user", accountingAccess: true }).includes("app-accounting"));
});

/* --------------------------------------------------------- service on SQLite */

function makeDb() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, disabled INTEGER DEFAULT 0, deleted_at INTEGER);
		CREATE TABLE drive_items (id TEXT PRIMARY KEY, owner_id TEXT, parent_id TEXT, kind TEXT, name TEXT, content_type TEXT, trashed_at INTEGER);
		CREATE TABLE drive_shares (id TEXT PRIMARY KEY, item_id TEXT, user_id TEXT, role TEXT);
		INSERT INTO users VALUES
			('u1','admin@example.com','Admin','admin',0,NULL),
			('u2','ucetni@example.com','Účetní','user',0,NULL),
			('u3','stranger@example.com','Stranger','user',0,NULL);
		INSERT INTO drive_items VALUES
			('d1','u2',NULL,'file','smlouva.pdf','application/pdf',NULL),
			('d2','u3',NULL,'file','secret.pdf','application/pdf',NULL);
	`);
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => sqlite.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
		run: async () => sqlite.prepare(sql).run(...args),
	});
	return { prepare: (sql) => wrap(sql) };
}

const admin = { id: "u1", email: "admin@example.com", name: "Admin", role: "admin" };
const selected = { id: "u2", email: "ucetni@example.com", name: "Účetní", role: "user" };
const stranger = { id: "u3", email: "stranger@example.com", name: "Stranger", role: "user" };

const draftInput = {
	direction: "issued",
	partner: { name: "Odběratel a.s.", ico: "12345679", dic: "CZ12345679", street: "Vedlejší 2", city: "Brno", zip: "602 00", country: "CZ", email: "faktury@odberatel.example" },
	items: [item("Práce", 2000, 100000, 2100)],
	issueDate: "2026-12-21",
	taxableDate: "2026-12-21",
	dueDate: "2027-01-04",
};

test("service: access gate, settings, invoice lifecycle, payments, reminder", async () => {
	const db = makeDb();

	// Fail-closed: a non-selected user is refused everywhere, settings are admin-only.
	await assert.rejects(() => service.listInvoices(db, stranger), /only for administrators/);
	await assert.rejects(() => service.accountingOverview(db, stranger), /only for administrators/);
	await assert.rejects(() => service.createInvoiceDraft(db, stranger, draftInput), /only for administrators/);
	await assert.rejects(() => service.updateAccountingSettings(db, selected, SETTINGS, []), /Only an administrator/);
	assert.equal(await service.hasAccountingAccess(db, admin), true);
	assert.equal(await service.hasAccountingAccess(db, selected), false);

	// Admin configures the plugin and selects u2.
	const { users } = await service.updateAccountingSettings(db, admin, SETTINGS, ["u2"]);
	assert.equal(users.find((user) => user.id === "u2").hasAccess, true);
	assert.equal(users.find((user) => user.id === "u3").hasAccess, false);
	assert.equal(await service.hasAccountingAccess(db, selected), true);
	await assert.rejects(() => service.updateAccountingSettings(db, admin, SETTINGS, ["u_nope"]), /not an active/);

	// Assistant-proposed draft: always a draft, source recorded.
	const assistantDraft = await service.createInvoiceDraft(db, selected, draftInput, "assistant");
	assert.equal(assistantDraft.status, "draft");
	assert.equal(assistantDraft.source, "assistant");
	assert.equal(assistantDraft.number, "");
	assert.equal(assistantDraft.totalMinor, 242000);

	// Issuing assigns the series number + variable symbol and advances the series.
	const issued = await service.issueInvoice(db, selected, assistantDraft.id);
	assert.equal(issued.status, "issued");
	assert.match(issued.number, /^FV\d{4}0001$/);
	assert.equal(issued.variableSymbol, issued.number.replace(/\D/g, ""));
	assert.equal(issued.iban, "CZ6508000000192000145399");
	const second = await service.createInvoiceDraft(db, selected, draftInput);
	const issuedSecond = await service.issueInvoice(db, selected, second.id);
	assert.match(issuedSecond.number, /0002$/);
	// Duplicate manual number is refused.
	await assert.rejects(
		() => service.createInvoiceDraft(db, selected, { ...draftInput, number: issued.number }),
		/already exists/,
	);
	// Issued invoices cannot be edited beyond note/attachment, nor deleted.
	const edited = await service.updateInvoice(db, selected, issued.id, { ...draftInput, note: "poznámka", items: [item("Hack", 1000, 1, 0)] });
	assert.equal(edited.totalMinor, 242000);
	assert.equal(edited.note, "poznámka");
	await assert.rejects(() => service.deleteInvoiceDraft(db, selected, issued.id), /Only a draft/);

	// Partial payment → partially paid + linked ledger row; overpay refused.
	await assert.rejects(
		() => service.recordInvoicePayment(db, selected, issued.id, { amountMinor: 242001 }),
		/exceeds/,
	);
	const partial = await service.recordInvoicePayment(db, selected, issued.id, { amountMinor: 100000, date: "2026-12-22" });
	assert.equal(partial.status, "issued");
	assert.equal(partial.paidMinor, 100000);
	let transactions = await service.listTransactions(db, selected);
	assert.equal(transactions.length, 1);
	assert.equal(transactions[0].kind, "income");
	assert.equal(transactions[0].amountMinor, 100000);
	assert.equal(transactions[0].invoiceId, issued.id);
	// The linked row cannot be edited/deleted directly.
	await assert.rejects(() => service.deleteTransaction(db, selected, transactions[0].id), /invoice payment/);

	// Reminder is prepared text only, counted, never sent.
	const reminder = await service.remindInvoice(db, selected, issued.id, "cs");
	assert.match(reminder.text, new RegExp(issued.number));
	assert.equal(reminder.invoice.reminderCount, 1);
	assert.equal(reminder.partnerEmail, "faktury@odberatel.example");

	// Pay the rest → paid; cancel refused; reopen clears payment + ledger row.
	const paid = await service.recordInvoicePayment(db, selected, issued.id, { date: "2026-12-23" });
	assert.equal(paid.status, "paid");
	await assert.rejects(() => service.cancelInvoice(db, selected, issued.id), /cannot be cancelled/);
	await assert.rejects(() => service.remindInvoice(db, selected, issued.id, "cs"), /unpaid/);
	const reopened = await service.reopenInvoice(db, selected, issued.id);
	assert.equal(reopened.status, "issued");
	assert.equal(reopened.paidMinor, 0);
	transactions = await service.listTransactions(db, selected);
	assert.equal(transactions.length, 0);

	// Cancel an unpaid issued invoice.
	const cancelled = await service.cancelInvoice(db, selected, issuedSecond.id);
	assert.equal(cancelled.status, "cancelled");

	// Received invoice + manual expense + overview.
	const received = await service.createInvoiceDraft(db, selected, {
		...draftInput, direction: "received", number: "2026-118",
		items: [item("Materiál", 1000, 100000, 2100)],
	});
	await service.issueInvoice(db, selected, received.id);
	await service.saveTransaction(db, selected, {
		kind: "expense", date: "2026-12-20", description: "Poštovné", category: "služby",
		amountMinor: 12100, vatRateBps: 2100, partnerName: "Česká pošta",
	});
	const overview = await service.accountingOverview(db, selected);
	assert.equal(overview.receivablesMinor, 242000);
	assert.equal(overview.payablesMinor, 121000);
	assert.equal(overview.expenseYearMinor, 12100);

	// Drive attachment: own file resolves its real name, a stranger's is refused.
	const withAttachment = await service.createInvoiceDraft(db, selected, { ...draftInput, attachmentDriveId: "d1" });
	assert.equal(withAttachment.attachmentName, "smlouva.pdf");
	await assert.rejects(
		() => service.createInvoiceDraft(db, selected, { ...draftInput, attachmentDriveId: "d2" }),
		/not accessible/,
	);

	// Scope off: received invoices disappear from the API surface.
	await service.updateAccountingSettings(db, admin, {
		...SETTINGS,
		scope: { issuedInvoices: true, receivedInvoices: false, expenses: true, payroll: false, inventory: false },
	}, ["u2"]);
	await assert.rejects(
		() => service.createInvoiceDraft(db, selected, { ...draftInput, direction: "received" }),
		/switched off/,
	);
	const listed = await service.listInvoices(db, selected);
	assert.ok(listed.every((invoice) => invoice.direction === "issued"));
});

test("service: issuing is blocked while náležitosti are missing", async () => {
	const db = makeDb();
	// Default settings: no subject name/bank account at all.
	await service.updateAccountingSettings(db, admin, core.DEFAULT_ACCOUNTING_SETTINGS, ["u2"]);
	const draft = await service.createInvoiceDraft(db, selected, draftInput);
	await assert.rejects(() => service.issueInvoice(db, selected, draft.id), /cannot be issued/);
	const detail = await service.getInvoice(db, selected, draft.id);
	assert.ok(detail.requirements.some((issue) => issue.severity === "error"));
});

/* ------------------------------------------------------------ static wiring */

test("module is registered default-off with tile, scopes, migrations, backups, help", () => {
	const modules = readFileSync(join(root, "src/lib/workspace/modules.ts"), "utf8");
	assert.match(modules, /id: "accounting", name: "OpenAccounting"[^}]*defaultEnabled: false, appId: "app-accounting"/);
	assert.doesNotMatch(modules, /id: "accounting"[^}]*unavailable/);
	const availability = readFileSync(join(root, "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availability, /app-accounting.*\/accounting.*apps\.accounting/);
	assert.match(availability, /accountingAccess/);
	const availabilityServer = readFileSync(join(root, "src/lib/apps/availability.ts"), "utf8");
	assert.match(availabilityServer, /hasAccountingAccess/);
	const scopes = readFileSync(join(root, "src/lib/api/scopes.ts"), "utf8");
	assert.match(scopes, /"accounting:read", "accounting:write"/);
	const floating = readFileSync(join(root, "src/components/agent/floating-assistant.tsx"), "utf8");
	assert.match(floating, /"\/accounting"/);
	const registry = readFileSync(join(root, "src/lib/tools/registry.ts"), "utf8");
	assert.match(registry, /accountingTools\(env\)/);
	assert.ok(existsSync(join(root, "public/icons/apps/accounting.svg")));
	for (const [dirName, tag] of [
		["drizzle/migrations", "0146_ep_accounting.sql"],
		["drizzle/migrations-pg", "0070_ep_accounting.sql"],
		["drizzle/migrations-mysql", "0070_ep_accounting.sql"],
	]) {
		const path = join(root, dirName, tag);
		assert.ok(existsSync(path), path);
		const sql = readFileSync(path, "utf8");
		for (const table of ["ep_accounting_settings", "ep_accounting_access", "ep_accounting_partners", "ep_accounting_invoices", "ep_accounting_transactions"]) {
			assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${tag} ${table}`);
		}
		const journal = JSON.parse(readFileSync(join(root, dirName, "meta/_journal.json"), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === tag.replace(".sql", "")), `${tag} journal`);
	}
	assert.match(readFileSync(join(root, "drizzle/migrations-mysql/0070_ep_accounting.sql"), "utf8"), /LONGTEXT/);
	for (const file of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const content = readFileSync(join(root, file), "utf8");
		for (const table of ["ep_accounting_settings", "ep_accounting_invoices", "ep_accounting_transactions"]) {
			assert.ok(content.includes(`"${table}"`), `${file} ${table}`);
		}
	}
	const help = readFileSync(join(root, "src/lib/help/articles.ts"), "utf8");
	assert.match(help, /slug: "openaccounting-invoices"/);
	// Fail-closed gates on every surface.
	const http = readFileSync(join(root, "src/lib/accounting/http.ts"), "utf8");
	assert.match(http, /isWorkspaceModuleEnabled\(env\.DB, "accounting"\)/);
	assert.match(http, /hasAccountingAccess/);
	const apiAuth = readFileSync(join(root, "src/lib/accounting/api-auth.ts"), "utf8");
	assert.match(apiAuth, /accountingAccessLevel/);
	assert.match(apiAuth, /accounting:write/);
	const pluginsPage = readFileSync(join(root, "src/app/(admin)/plugins/page.tsx"), "utf8");
	assert.match(pluginsPage, /AccountingSettingsForm/);
});

test("guardrail: the assistant can draft/check/summarise, never issue/send/pay", () => {
	const tools = readFileSync(join(root, "src/lib/accounting/tools.ts"), "utf8");
	const names = [...tools.matchAll(/name: "(accounting_[a-z_]+)"/g)].map((match) => match[1]);
	assert.deepEqual(names.sort(), [
		"accounting_check_invoice",
		"accounting_draft_invoice",
		"accounting_list_invoices",
		"accounting_overview",
	]);
	// No tool reaches the issuing/sending/payment paths of the service.
	for (const forbidden of ["issueInvoice", "recordInvoicePayment", "cancelInvoice", "remindInvoice", "reopenInvoice"]) {
		assert.ok(!tools.includes(forbidden), `tools.ts must not reference ${forbidden}`);
	}
	assert.match(tools, /createInvoiceDraft\(db, actor, input, "assistant"\)/);
	assert.match(tools, /requireAccountingAccess/);
	// The draft creation path always stores a draft.
	const serviceSource = readFileSync(join(root, "src/lib/accounting/service.ts"), "utf8");
	assert.match(serviceSource, /VALUES \(\?, \?, \?, 'draft'/);
	// Assistant context tells the model the same boundary.
	const context = readFileSync(join(root, "src/lib/agent/assistant-context.ts"), "utf8");
	assert.match(context, /never claim you issued or sent an invoice/);
});
