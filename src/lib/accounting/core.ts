/*
 * OpenAccounting core model (pure, no imports, so node:test can load it
 * directly and the client page can reuse the same validation/math).
 *
 * Money is ALWAYS integer minor units (haléře for CZK): no float ever
 * represents an amount. Quantities are integer milli-units (1.5 ks = 1500)
 * and VAT rates integer basis points (21 % = 2100), so every multiplication
 * below is exact integer arithmetic (BigInt where a product could overflow
 * the safe-integer range) with one explicit half-up rounding step.
 *
 * VAT is computed per rate group on the summed tax base (the Czech tax
 * document rule), then allocated back to the lines by largest remainder so
 * line VAT amounts always sum exactly to the group VAT (ISDOC consistency).
 * A non-VAT-payer's invoices carry no VAT at all: rates are forced to 0 and
 * the unit price is the final price.
 */

export type SubjectType = "osvc" | "company";
export type InvoiceDirection = "issued" | "received";
export type InvoiceStatus = "draft" | "issued" | "paid" | "cancelled";
export type EffectiveInvoiceStatus = InvoiceStatus | "partially_paid" | "overdue";
export type PaymentMethod = "transfer" | "cash" | "card";
export type TransactionKind = "income" | "expense";

/** Which sections the admin switched on in the plugin settings. */
export type AccountingScope = {
	issuedInvoices: boolean;
	receivedInvoices: boolean;
	expenses: boolean;
	/** Reserved: payroll is not implemented yet; the settings UI keeps it off. */
	payroll: boolean;
	/** Reserved: inventory is not implemented yet; the settings UI keeps it off. */
	inventory: boolean;
};

export type NumberSeries = {
	prefix: string;
	padding: number;
	includeYear: boolean;
	/** Next sequence number to hand out (admin-editable starting point). */
	nextNumber: number;
};

export type AccountingSettings = {
	subjectType: SubjectType;
	vatPayer: boolean;
	scope: AccountingScope;
	name: string;
	ico: string;
	dic: string;
	street: string;
	city: string;
	zip: string;
	country: string;
	email: string;
	phone: string;
	/** Czech domestic format "prefix-account/bankCode" (prefix optional). */
	bankAccount: string;
	iban: string;
	swift: string;
	currency: string;
	defaultDueDays: number;
	issuedSeries: NumberSeries;
	receivedSeries: NumberSeries;
	/** Round the payable total to whole currency units (haléřové vyrovnání). */
	roundTotalToWhole: boolean;
};

export const DEFAULT_ACCOUNTING_SETTINGS: AccountingSettings = {
	subjectType: "osvc",
	vatPayer: false,
	scope: { issuedInvoices: true, receivedInvoices: true, expenses: true, payroll: false, inventory: false },
	name: "",
	ico: "",
	dic: "",
	street: "",
	city: "",
	zip: "",
	country: "CZ",
	email: "",
	phone: "",
	bankAccount: "",
	iban: "",
	swift: "",
	currency: "CZK",
	defaultDueDays: 14,
	issuedSeries: { prefix: "FV", padding: 4, includeYear: true, nextNumber: 1 },
	receivedSeries: { prefix: "FP", padding: 4, includeYear: true, nextNumber: 1 },
	roundTotalToWhole: false,
};

/** Counterparty snapshot stored on the invoice (and reusable via partners). */
export type PartnerSnapshot = {
	partnerId: string | null;
	name: string;
	ico: string;
	dic: string;
	street: string;
	city: string;
	zip: string;
	country: string;
	email: string;
};

export const EMPTY_PARTNER: PartnerSnapshot = {
	partnerId: null, name: "", ico: "", dic: "", street: "", city: "", zip: "", country: "CZ", email: "",
};

export type InvoiceItem = {
	description: string;
	/** Quantity × 1000 (integer milli-units). */
	quantityMilli: number;
	unit: string;
	/** Unit price in minor units, excluding VAT for a VAT payer. */
	unitPriceMinor: number;
	/** VAT rate in basis points: 2100 = 21 %, 1200 = 12 %, 0, or custom. */
	vatRateBps: number;
};

export type ComputedLine = InvoiceItem & {
	netMinor: number;
	vatMinor: number;
	grossMinor: number;
};

export type VatGroup = { vatRateBps: number; netMinor: number; vatMinor: number; grossMinor: number };

export type InvoiceTotals = {
	lines: ComputedLine[];
	vatGroups: VatGroup[];
	netMinor: number;
	vatMinor: number;
	/** net + vat, before the optional whole-unit rounding. */
	grossMinor: number;
	roundingMinor: number;
	/** What the payer actually pays: gross + rounding. */
	totalMinor: number;
};

export type Invoice = {
	id: string;
	direction: InvoiceDirection;
	/** Empty while a draft that was never numbered. Unique per direction once set. */
	number: string;
	status: InvoiceStatus;
	issueDate: string;
	/** DUZP (datum uskutečnění zdanitelného plnění). */
	taxableDate: string;
	dueDate: string;
	currency: string;
	partner: PartnerSnapshot;
	items: InvoiceItem[];
	netMinor: number;
	vatMinor: number;
	roundingMinor: number;
	totalMinor: number;
	vatGroups: VatGroup[];
	paidMinor: number;
	paidDate: string;
	paymentMethod: PaymentMethod;
	variableSymbol: string;
	constantSymbol: string;
	specificSymbol: string;
	/** Supplier bank details snapshot (issued invoices): where to pay. */
	bankAccount: string;
	iban: string;
	note: string;
	attachmentDriveId: string;
	attachmentName: string;
	reminderCount: number;
	lastReminderAt: number | null;
	/** "manual" | "assistant" — an assistant draft is never issued by the assistant. */
	source: string;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type AccountingTransaction = {
	id: string;
	kind: TransactionKind;
	date: string;
	description: string;
	category: string;
	/** Gross amount in minor units, always positive; `kind` carries the sign. */
	amountMinor: number;
	vatRateBps: number | null;
	vatMinor: number;
	partnerName: string;
	invoiceId: string | null;
	attachmentDriveId: string;
	attachmentName: string;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export const ACCOUNTING_LIMITS = {
	itemsPerInvoice: 200,
	descriptionLength: 500,
	nameLength: 200,
	noteLength: 4000,
	/** ±10^13 minor units = ±100 mld. Kč; far beyond any real invoice, still exact. */
	maxMinor: 10_000_000_000_000,
	maxQuantityMilli: 1_000_000_000,
	maxVatRateBps: 10_000,
	listLimit: 500,
} as const;

/** Standard Czech VAT rates offered first in the UI; custom rates stay possible. */
export const STANDARD_VAT_RATES_BPS = [2100, 1200, 0] as const;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): Result<never> => ({ ok: false, error });
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/* ------------------------------------------------------------------ money */

/** Exact integer division rounded half away from zero (Czech "matematické" rounding for positives). */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
	if (denominator <= 0n) throw new Error("denominator must be positive");
	const negative = numerator < 0n;
	const abs = negative ? -numerator : numerator;
	const quotient = (abs * 2n + denominator) / (denominator * 2n);
	return negative ? -quotient : quotient;
}

/**
 * Parse a user-typed amount ("1 234,56", "1234.56", "-50") into minor units.
 * Returns null for anything that is not an exact amount with ≤2 decimals —
 * never a float approximation.
 */
export function parseMoneyToMinor(value: unknown): number | null {
	if (typeof value === "number") {
		// Accept an already-minor integer only via the *Minor fields; a bare
		// number here would be ambiguous, so refuse it.
		return null;
	}
	if (typeof value !== "string") return null;
	const cleaned = value.replace(/[\s  ]/g, "").replace(/Kč|CZK|€|EUR|\$|USD/gi, "");
	const match = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(cleaned);
	if (!match) return null;
	const minor = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
	const signed = match[1] === "-" ? -minor : minor;
	if (signed > BigInt(ACCOUNTING_LIMITS.maxMinor) || signed < -BigInt(ACCOUNTING_LIMITS.maxMinor)) return null;
	return Number(signed);
}

/** "1234.56" — the decimal form ISDOC/SPAYD/CSV need, from minor units. */
export function minorToDecimalString(minor: number): string {
	const negative = minor < 0;
	const abs = Math.abs(Math.trunc(minor));
	return `${negative ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function formatMinor(minor: number, currency = "CZK", locale = "cs-CZ"): string {
	try {
		return new Intl.NumberFormat(locale, { style: "currency", currency }).format(minor / 100);
	} catch {
		return `${minorToDecimalString(minor)} ${currency}`;
	}
}

/** Parse a quantity ("1,5", "2") into integer milli-units; ≤3 decimals. */
export function parseQuantityToMilli(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const match = /^(-?)(\d+)(?:[.,](\d{1,3}))?$/.exec(value.trim().replace(/\s/g, ""));
	if (!match) return null;
	const milli = Number(match[2]) * 1000 + Number((match[3] ?? "").padEnd(3, "0") || "0");
	const signed = match[1] === "-" ? -milli : milli;
	if (Math.abs(signed) > ACCOUNTING_LIMITS.maxQuantityMilli) return null;
	return signed;
}

export function formatQuantityMilli(milli: number): string {
	const negative = milli < 0;
	const abs = Math.abs(milli);
	const whole = Math.floor(abs / 1000);
	const frac = String(abs % 1000).padStart(3, "0").replace(/0+$/, "");
	return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Parse a VAT rate typed as percent ("21", "12,5") into basis points. */
export function parseVatRateToBps(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(value.trim().replace(/%$/, "").trim());
	if (!match) return null;
	const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
	return bps <= ACCOUNTING_LIMITS.maxVatRateBps ? bps : null;
}

export function formatVatRateBps(bps: number): string {
	const whole = Math.floor(bps / 100);
	const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
	return frac ? `${whole}.${frac}` : `${whole}`;
}

/* ------------------------------------------------------------------ dates */

export function isValidDateString(value: unknown): value is string {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [y, m, d] = value.split("-").map(Number);
	if (m < 1 || m > 12 || d < 1 || d > 31) return false;
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function addDays(date: string, days: number): string {
	const [y, m, d] = date.split("-").map(Number);
	const next = new Date(Date.UTC(y, m - 1, d + days));
	return next.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
	const parse = (s: string) => {
		const [y, m, d] = s.split("-").map(Number);
		return Date.UTC(y, m - 1, d);
	};
	return Math.round((parse(to) - parse(from)) / 86_400_000);
}

export function todayString(now = new Date()): string {
	return now.toISOString().slice(0, 10);
}

/* ------------------------------------------------------- Czech identifiers */

/** IČO: 8 digits with the mod-11 check digit. */
export function isValidIco(value: unknown): boolean {
	if (typeof value !== "string") return false;
	const ico = value.replace(/\s/g, "");
	if (!/^\d{8}$/.test(ico)) return false;
	let sum = 0;
	for (let i = 0; i < 7; i += 1) sum += Number(ico[i]) * (8 - i);
	const check = (11 - (sum % 11)) % 10;
	return check === Number(ico[7]);
}

/** DIČ for a Czech subject: CZ + 8–10 digits. Other EU VAT ids: CC + 2–12 alphanumerics. */
export function isValidDic(value: unknown): boolean {
	if (typeof value !== "string") return false;
	const dic = value.replace(/\s/g, "").toUpperCase();
	if (dic.startsWith("CZ")) return /^CZ\d{8,10}$/.test(dic);
	return /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(dic);
}

export function normalizeIban(value: unknown): string {
	return typeof value === "string" ? value.replace(/\s/g, "").toUpperCase() : "";
}

/** IBAN mod-97 check (ISO 13616), generic length 15–34, CZ/SK pinned to 24. */
export function isValidIban(value: unknown): boolean {
	const iban = normalizeIban(value);
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
	if ((iban.startsWith("CZ") || iban.startsWith("SK")) && iban.length !== 24) return false;
	const rearranged = iban.slice(4) + iban.slice(0, 4);
	let remainder = 0;
	for (const char of rearranged) {
		const digits = char >= "A" && char <= "Z" ? String(char.charCodeAt(0) - 55) : char;
		for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
	}
	return remainder === 1;
}

export type CzBankAccount = { prefix: string; account: string; bankCode: string };

const CZ_ACCOUNT_WEIGHTS = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];
const CZ_PREFIX_WEIGHTS = [10, 5, 8, 4, 2, 1];

function czChecksumOk(digits: string, weights: number[]): boolean {
	const padded = digits.padStart(weights.length, "0");
	let sum = 0;
	for (let i = 0; i < weights.length; i += 1) sum += Number(padded[i]) * weights[i];
	return sum % 11 === 0;
}

/** Parse "prefix-account/bankCode" or "account/bankCode" with Czech checksums. */
export function parseCzBankAccount(value: unknown): CzBankAccount | null {
	if (typeof value !== "string") return null;
	const match = /^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/.exec(value.replace(/\s/g, ""));
	if (!match) return null;
	const prefix = match[1] ?? "";
	const account = match[2];
	const bankCode = match[3];
	if (prefix && !czChecksumOk(prefix, CZ_PREFIX_WEIGHTS)) return null;
	if (!czChecksumOk(account, CZ_ACCOUNT_WEIGHTS)) return null;
	return { prefix, account, bankCode };
}

/** Czech domestic account → IBAN (needed for the SPAYD QR payment). */
export function czAccountToIban(account: CzBankAccount): string {
	const bban = account.bankCode + account.prefix.padStart(6, "0") + account.account.padStart(10, "0");
	// Check digits: 98 - mod97(BBAN + "CZ00"), C=12, Z=35.
	let remainder = 0;
	for (const char of `${bban}123500`) remainder = (remainder * 10 + Number(char)) % 97;
	return `CZ${String(98 - remainder).padStart(2, "0")}${bban}`;
}

/** The IBAN payments should go to: explicit IBAN wins, else derive from the CZ account. */
export function deriveIban(settings: Pick<AccountingSettings, "iban" | "bankAccount">): string {
	const iban = normalizeIban(settings.iban);
	if (iban) return iban;
	const parsed = parseCzBankAccount(settings.bankAccount);
	return parsed ? czAccountToIban(parsed) : "";
}

export function isValidVariableSymbol(value: unknown): boolean {
	return typeof value === "string" && /^\d{1,10}$/.test(value);
}

/** Variable symbol from an invoice number: its digits, last 10. */
export function variableSymbolFromNumber(number: string): string {
	const digits = number.replace(/\D/g, "");
	return digits.slice(-10);
}

/* ----------------------------------------------------------------- totals */

export function computeInvoiceTotals(
	items: InvoiceItem[],
	options: { vatPayer: boolean; roundTotalToWhole?: boolean },
): InvoiceTotals {
	const lines: ComputedLine[] = items.map((item) => {
		const vatRateBps = options.vatPayer ? item.vatRateBps : 0;
		const netMinor = Number(
			divRoundHalfUp(BigInt(item.quantityMilli) * BigInt(item.unitPriceMinor), 1000n),
		);
		return { ...item, vatRateBps, netMinor, vatMinor: 0, grossMinor: netMinor };
	});

	// VAT per rate group on the summed base; allocate to lines by largest
	// remainder so Σ line VAT = group VAT exactly.
	const groups = new Map<number, ComputedLine[]>();
	for (const line of lines) {
		const group = groups.get(line.vatRateBps) ?? [];
		group.push(line);
		groups.set(line.vatRateBps, group);
	}
	const vatGroups: VatGroup[] = [];
	for (const [vatRateBps, group] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
		const netMinor = group.reduce((sum, line) => sum + line.netMinor, 0);
		const vatMinor = Number(divRoundHalfUp(BigInt(netMinor) * BigInt(vatRateBps), 10_000n));
		if (vatRateBps === 0) {
			for (const line of group) line.vatMinor = 0;
		} else {
			const exact = group.map((line) => {
				const numerator = BigInt(line.netMinor) * BigInt(vatRateBps);
				// Mathematical floor division by 10000 (numerator may be negative).
				let floor = numerator / 10_000n;
				let remainder = numerator % 10_000n;
				if (remainder < 0n) {
					floor -= 1n;
					remainder += 10_000n;
				}
				return { line, floor: Number(floor), remainder: Number(remainder) };
			});
			let remaining = vatMinor - exact.reduce((sum, entry) => sum + entry.floor, 0);
			for (const entry of exact) entry.line.vatMinor = entry.floor;
			const byRemainder = [...exact].sort((a, b) => b.remainder - a.remainder);
			for (const entry of byRemainder) {
				if (remaining <= 0) break;
				entry.line.vatMinor += 1;
				remaining -= 1;
			}
		}
		for (const line of group) line.grossMinor = line.netMinor + line.vatMinor;
		vatGroups.push({ vatRateBps, netMinor, vatMinor, grossMinor: netMinor + vatMinor });
	}

	const netMinor = lines.reduce((sum, line) => sum + line.netMinor, 0);
	const vatMinor = lines.reduce((sum, line) => sum + line.vatMinor, 0);
	const grossMinor = netMinor + vatMinor;
	const roundingMinor = options.roundTotalToWhole
		? Number(divRoundHalfUp(BigInt(grossMinor), 100n)) * 100 - grossMinor
		: 0;
	return { lines, vatGroups, netMinor, vatMinor, grossMinor, roundingMinor, totalMinor: grossMinor + roundingMinor };
}

export function effectiveStatus(
	invoice: Pick<Invoice, "status" | "dueDate" | "paidMinor" | "totalMinor">,
	today: string,
): EffectiveInvoiceStatus {
	if (invoice.status !== "issued") return invoice.status;
	if (invoice.totalMinor > 0 && invoice.paidMinor >= invoice.totalMinor) return "paid";
	if (invoice.paidMinor > 0) return "partially_paid";
	if (invoice.dueDate && invoice.dueDate < today) return "overdue";
	return "issued";
}

/** Unpaid remainder (never negative). */
export const outstandingMinor = (invoice: Pick<Invoice, "totalMinor" | "paidMinor" | "status">): number =>
	invoice.status === "issued" ? Math.max(0, invoice.totalMinor - invoice.paidMinor) : 0;

/* --------------------------------------------------------------- numbering */

export function formatInvoiceNumber(series: NumberSeries, sequence: number, issueDate: string): string {
	const year = isValidDateString(issueDate) ? issueDate.slice(0, 4) : "";
	const seq = String(sequence).padStart(Math.max(1, series.padding), "0");
	return `${series.prefix}${series.includeYear ? year : ""}${seq}`;
}

/* -------------------------------------------------------------- validation */

const cleanString = (value: unknown, max: number): string =>
	typeof value === "string" ? value.trim().slice(0, max) : "";

function cleanSeries(value: unknown, fallback: NumberSeries): Result<NumberSeries> {
	if (!isRecord(value)) return { ok: true, value: { ...fallback } };
	const prefix = cleanString(value.prefix, 12);
	if (!/^[A-Za-z0-9/-]*$/.test(prefix)) return fail("Number series prefix may contain only letters, digits, '-' and '/'");
	const padding = Number(value.padding ?? fallback.padding);
	const nextNumber = Number(value.nextNumber ?? fallback.nextNumber);
	if (!Number.isInteger(padding) || padding < 1 || padding > 10) return fail("Number series padding must be 1–10");
	if (!Number.isInteger(nextNumber) || nextNumber < 1 || nextNumber > 999_999_999) {
		return fail("Next number in the series must be a positive integer");
	}
	return { ok: true, value: { prefix, padding, includeYear: value.includeYear !== false, nextNumber } };
}

export function validateSettingsInput(input: unknown): Result<AccountingSettings> {
	if (!isRecord(input)) return fail("Settings must be an object");
	const defaults = DEFAULT_ACCOUNTING_SETTINGS;
	const subjectType = input.subjectType === "company" ? "company" : input.subjectType === "osvc" ? "osvc" : null;
	if (!subjectType) return fail("Subject type must be 'osvc' or 'company'");
	const scopeInput = isRecord(input.scope) ? input.scope : {};
	const scope: AccountingScope = {
		issuedInvoices: scopeInput.issuedInvoices !== false,
		receivedInvoices: scopeInput.receivedInvoices !== false,
		expenses: scopeInput.expenses !== false,
		// Payroll and inventory are not implemented yet; the settings UI shows
		// them as unavailable and they can never be switched on from the API.
		payroll: false,
		inventory: false,
	};
	const settings: AccountingSettings = {
		subjectType,
		vatPayer: input.vatPayer === true,
		scope,
		name: cleanString(input.name, ACCOUNTING_LIMITS.nameLength),
		ico: cleanString(input.ico, 16).replace(/\s/g, ""),
		dic: cleanString(input.dic, 16).replace(/\s/g, "").toUpperCase(),
		street: cleanString(input.street, 200),
		city: cleanString(input.city, 100),
		zip: cleanString(input.zip, 12),
		country: (cleanString(input.country, 2) || "CZ").toUpperCase(),
		email: cleanString(input.email, 200),
		phone: cleanString(input.phone, 40),
		bankAccount: cleanString(input.bankAccount, 32).replace(/\s/g, ""),
		iban: normalizeIban(input.iban),
		swift: cleanString(input.swift, 11).toUpperCase(),
		currency: (cleanString(input.currency, 3) || "CZK").toUpperCase(),
		defaultDueDays: Number(input.defaultDueDays ?? defaults.defaultDueDays),
		issuedSeries: defaults.issuedSeries,
		receivedSeries: defaults.receivedSeries,
		roundTotalToWhole: input.roundTotalToWhole === true,
	};
	if (settings.ico && !isValidIco(settings.ico)) return fail("IČO is not valid (8 digits with a check digit)");
	if (settings.dic && !isValidDic(settings.dic)) return fail("DIČ is not valid (e.g. CZ12345678)");
	if (settings.vatPayer && settings.dic && !settings.dic.startsWith("CZ") && settings.country === "CZ") {
		return fail("A Czech VAT payer's DIČ starts with CZ");
	}
	if (settings.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email)) return fail("Contact email is not valid");
	if (settings.bankAccount && !parseCzBankAccount(settings.bankAccount)) {
		return fail("Bank account is not a valid Czech account (prefix-account/bankCode)");
	}
	if (settings.iban && !isValidIban(settings.iban)) return fail("IBAN is not valid");
	if (!/^[A-Z]{3}$/.test(settings.currency)) return fail("Currency must be a 3-letter code");
	if (!/^[A-Z]{2}$/.test(settings.country)) return fail("Country must be a 2-letter code");
	if (!Number.isInteger(settings.defaultDueDays) || settings.defaultDueDays < 0 || settings.defaultDueDays > 365) {
		return fail("Default due days must be 0–365");
	}
	const issued = cleanSeries(input.issuedSeries, defaults.issuedSeries);
	if (!issued.ok) return issued;
	const received = cleanSeries(input.receivedSeries, defaults.receivedSeries);
	if (!received.ok) return received;
	settings.issuedSeries = issued.value;
	settings.receivedSeries = received.value;
	return { ok: true, value: settings };
}

export function validatePartnerInput(input: unknown): Result<PartnerSnapshot> {
	if (!isRecord(input)) return fail("Partner must be an object");
	const partner: PartnerSnapshot = {
		partnerId: typeof input.partnerId === "string" && input.partnerId ? input.partnerId.slice(0, 191) : null,
		name: cleanString(input.name, ACCOUNTING_LIMITS.nameLength),
		ico: cleanString(input.ico, 16).replace(/\s/g, ""),
		dic: cleanString(input.dic, 16).replace(/\s/g, "").toUpperCase(),
		street: cleanString(input.street, 200),
		city: cleanString(input.city, 100),
		zip: cleanString(input.zip, 12),
		country: (cleanString(input.country, 2) || "CZ").toUpperCase(),
		email: cleanString(input.email, 200),
	};
	if (!partner.name) return fail("Partner name is required");
	if (partner.ico && !isValidIco(partner.ico)) return fail("Partner IČO is not valid");
	if (partner.dic && !isValidDic(partner.dic)) return fail("Partner DIČ is not valid");
	if (partner.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partner.email)) return fail("Partner email is not valid");
	return { ok: true, value: partner };
}

export function validateItemsInput(input: unknown): Result<InvoiceItem[]> {
	if (!Array.isArray(input)) return fail("Invoice items must be a list");
	if (input.length === 0) return fail("An invoice needs at least one item");
	if (input.length > ACCOUNTING_LIMITS.itemsPerInvoice) return fail("Too many invoice items");
	const items: InvoiceItem[] = [];
	for (const [index, raw] of input.entries()) {
		if (!isRecord(raw)) return fail(`Item ${index + 1} must be an object`);
		const description = cleanString(raw.description, ACCOUNTING_LIMITS.descriptionLength);
		if (!description) return fail(`Item ${index + 1} needs a description`);
		const quantityMilli = Number(raw.quantityMilli);
		const unitPriceMinor = Number(raw.unitPriceMinor);
		const vatRateBps = Number(raw.vatRateBps ?? 0);
		if (!Number.isInteger(quantityMilli) || quantityMilli === 0 || Math.abs(quantityMilli) > ACCOUNTING_LIMITS.maxQuantityMilli) {
			return fail(`Item ${index + 1} quantity is not valid`);
		}
		if (!Number.isInteger(unitPriceMinor) || Math.abs(unitPriceMinor) > ACCOUNTING_LIMITS.maxMinor) {
			return fail(`Item ${index + 1} unit price is not valid`);
		}
		if (!Number.isInteger(vatRateBps) || vatRateBps < 0 || vatRateBps > ACCOUNTING_LIMITS.maxVatRateBps) {
			return fail(`Item ${index + 1} VAT rate is not valid`);
		}
		items.push({
			description,
			quantityMilli,
			unit: cleanString(raw.unit, 16) || "ks",
			unitPriceMinor,
			vatRateBps,
		});
	}
	return { ok: true, value: items };
}

export type InvoiceInput = {
	direction: InvoiceDirection;
	number: string;
	issueDate: string;
	taxableDate: string;
	dueDate: string;
	partner: PartnerSnapshot;
	items: InvoiceItem[];
	paymentMethod: PaymentMethod;
	variableSymbol: string;
	constantSymbol: string;
	specificSymbol: string;
	note: string;
	attachmentDriveId: string;
};

export function validateInvoiceInput(input: unknown, defaults: { issueDate: string; dueDays: number }): Result<InvoiceInput> {
	if (!isRecord(input)) return fail("Invoice must be an object");
	const direction = input.direction === "received" ? "received" : input.direction === "issued" ? "issued" : null;
	if (!direction) return fail("Direction must be 'issued' or 'received'");
	const issueDate = isValidDateString(input.issueDate) ? input.issueDate : defaults.issueDate;
	const taxableDate = isValidDateString(input.taxableDate) ? input.taxableDate : issueDate;
	const dueDate = isValidDateString(input.dueDate) ? input.dueDate : addDays(issueDate, defaults.dueDays);
	const partner = validatePartnerInput(input.partner);
	if (!partner.ok) return partner;
	const items = validateItemsInput(input.items);
	if (!items.ok) return items;
	const paymentMethod: PaymentMethod =
		input.paymentMethod === "cash" ? "cash" : input.paymentMethod === "card" ? "card" : "transfer";
	const variableSymbol = cleanString(input.variableSymbol, 10);
	const constantSymbol = cleanString(input.constantSymbol, 4);
	const specificSymbol = cleanString(input.specificSymbol, 10);
	if (variableSymbol && !isValidVariableSymbol(variableSymbol)) return fail("Variable symbol must be up to 10 digits");
	if (constantSymbol && !/^\d{1,4}$/.test(constantSymbol)) return fail("Constant symbol must be up to 4 digits");
	if (specificSymbol && !/^\d{1,10}$/.test(specificSymbol)) return fail("Specific symbol must be up to 10 digits");
	const number = cleanString(input.number, 40);
	if (number && !/^[A-Za-z0-9][A-Za-z0-9/-]*$/.test(number)) return fail("Invoice number contains invalid characters");
	return {
		ok: true,
		value: {
			direction,
			number,
			issueDate,
			taxableDate,
			dueDate,
			partner: partner.value,
			items: items.value,
			paymentMethod,
			variableSymbol,
			constantSymbol,
			specificSymbol,
			note: cleanString(input.note, ACCOUNTING_LIMITS.noteLength),
			attachmentDriveId: cleanString(input.attachmentDriveId, 191),
		},
	};
}

export type TransactionInput = {
	kind: TransactionKind;
	date: string;
	description: string;
	category: string;
	amountMinor: number;
	vatRateBps: number | null;
	partnerName: string;
	attachmentDriveId: string;
};

export function validateTransactionInput(input: unknown): Result<TransactionInput> {
	if (!isRecord(input)) return fail("Transaction must be an object");
	const kind = input.kind === "income" ? "income" : input.kind === "expense" ? "expense" : null;
	if (!kind) return fail("Kind must be 'income' or 'expense'");
	if (!isValidDateString(input.date)) return fail("Date must be YYYY-MM-DD");
	const description = cleanString(input.description, ACCOUNTING_LIMITS.descriptionLength);
	if (!description) return fail("Description is required");
	const amountMinor = Number(input.amountMinor);
	if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > ACCOUNTING_LIMITS.maxMinor) {
		return fail("Amount must be a positive amount");
	}
	let vatRateBps: number | null = null;
	if (input.vatRateBps !== null && input.vatRateBps !== undefined && input.vatRateBps !== "") {
		vatRateBps = Number(input.vatRateBps);
		if (!Number.isInteger(vatRateBps) || vatRateBps < 0 || vatRateBps > ACCOUNTING_LIMITS.maxVatRateBps) {
			return fail("VAT rate is not valid");
		}
	}
	return {
		ok: true,
		value: {
			kind,
			date: input.date,
			description,
			category: cleanString(input.category, 80),
			amountMinor,
			vatRateBps,
			partnerName: cleanString(input.partnerName, ACCOUNTING_LIMITS.nameLength),
			attachmentDriveId: cleanString(input.attachmentDriveId, 191),
		},
	};
}

/** VAT contained in a gross amount at a rate (for expense/income records). */
export function vatInGrossMinor(grossMinor: number, vatRateBps: number): number {
	if (vatRateBps === 0) return 0;
	return Number(divRoundHalfUp(BigInt(grossMinor) * BigInt(vatRateBps), BigInt(10_000 + vatRateBps)));
}

/* ------------------------------------------- Czech invoice requirements */

export type RequirementIssue = { code: string; severity: "error" | "warning"; message: string };

/**
 * Náležitosti daňového dokladu / faktury (§ 29 zákona o DPH for a VAT payer,
 * the usual commercial essentials otherwise). Errors block issuing; warnings
 * are shown but do not. For a received invoice the supplier is the partner.
 */
export function checkInvoiceRequirements(
	invoice: Pick<Invoice, "direction" | "number" | "issueDate" | "taxableDate" | "dueDate" | "partner" | "items" | "paymentMethod" | "variableSymbol" | "bankAccount" | "iban" | "totalMinor">,
	settings: AccountingSettings,
): RequirementIssue[] {
	const issues: RequirementIssue[] = [];
	const error = (code: string, message: string) => issues.push({ code, severity: "error", message });
	const warning = (code: string, message: string) => issues.push({ code, severity: "warning", message });
	const supplier = invoice.direction === "issued"
		? { name: settings.name, ico: settings.ico, dic: settings.dic, street: settings.street, city: settings.city, zip: settings.zip }
		: invoice.partner;
	const customer = invoice.direction === "issued"
		? invoice.partner
		: { name: settings.name, ico: settings.ico, dic: settings.dic, street: settings.street, city: settings.city, zip: settings.zip };

	if (!supplier.name) error("supplier_name", "Supplier name is missing");
	if (!supplier.ico) warning("supplier_ico", "Supplier IČO is missing");
	else if (!isValidIco(supplier.ico)) error("supplier_ico_invalid", "Supplier IČO is not valid");
	if (!supplier.street || !supplier.city || !supplier.zip) warning("supplier_address", "Supplier address is incomplete");
	if (!customer.name) error("customer_name", "Customer name is missing");
	if (!customer.street || !customer.city || !customer.zip) warning("customer_address", "Customer address is incomplete");
	if (settings.vatPayer) {
		if (!supplier.dic) error("supplier_dic", "A VAT payer's tax document needs the supplier DIČ");
		else if (!isValidDic(supplier.dic)) error("supplier_dic_invalid", "Supplier DIČ is not valid");
		if (invoice.direction === "issued" && customer.ico && !customer.dic) {
			warning("customer_dic", "Customer has an IČO but no DIČ — check whether they are a VAT payer");
		}
		if (!invoice.taxableDate) error("taxable_date", "Taxable supply date (DUZP) is missing");
	}
	if (!invoice.number) warning("number", "Invoice has no number yet (assigned when issued)");
	if (!invoice.issueDate) error("issue_date", "Issue date is missing");
	if (!invoice.dueDate) error("due_date", "Due date is missing");
	if (invoice.dueDate && invoice.issueDate && invoice.dueDate < invoice.issueDate) {
		warning("due_before_issue", "Due date is before the issue date");
	}
	if (invoice.items.length === 0) error("items", "Invoice has no items");
	if (invoice.direction === "issued" && invoice.paymentMethod === "transfer") {
		if (!invoice.iban && !invoice.bankAccount) error("bank_account", "No bank account/IBAN for the payment");
		else if (invoice.iban && !isValidIban(invoice.iban)) error("iban_invalid", "IBAN is not valid");
		else if (!invoice.iban && invoice.bankAccount && !parseCzBankAccount(invoice.bankAccount)) {
			error("bank_account_invalid", "Bank account is not valid");
		}
		if (!invoice.variableSymbol) warning("variable_symbol", "Variable symbol is missing");
	}
	if (invoice.totalMinor === 0) warning("zero_total", "Invoice total is zero");
	return issues;
}

/* ------------------------------------------------------------------- SPAYD */

/**
 * Czech QR payment string (SPAYD 1.0, ČBA standard). Returns null when the
 * payment cannot be expressed (no/invalid IBAN, non-positive amount).
 */
export function buildSpayd(input: {
	iban: string;
	amountMinor: number;
	currency: string;
	variableSymbol?: string;
	constantSymbol?: string;
	specificSymbol?: string;
	message?: string;
	dueDate?: string;
}): string | null {
	const iban = normalizeIban(input.iban);
	if (!isValidIban(iban) || input.amountMinor <= 0) return null;
	const clean = (value: string) => value.replace(/[*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
	const parts = ["SPD", "1.0", `ACC:${iban}`, `AM:${minorToDecimalString(input.amountMinor)}`, `CC:${input.currency || "CZK"}`];
	if (input.variableSymbol && isValidVariableSymbol(input.variableSymbol)) parts.push(`X-VS:${input.variableSymbol}`);
	if (input.constantSymbol && /^\d{1,4}$/.test(input.constantSymbol)) parts.push(`X-KS:${input.constantSymbol}`);
	if (input.specificSymbol && /^\d{1,10}$/.test(input.specificSymbol)) parts.push(`X-SS:${input.specificSymbol}`);
	if (input.dueDate && isValidDateString(input.dueDate)) parts.push(`DT:${input.dueDate.replace(/-/g, "")}`);
	if (input.message) {
		const message = clean(input.message);
		if (message) parts.push(`MSG:${message}`);
	}
	return parts.join("*");
}

/** QR payment string for an issued invoice (outstanding remainder). */
export function invoiceSpayd(invoice: Invoice, settings: AccountingSettings): string | null {
	if (invoice.direction !== "issued" || invoice.status !== "issued") return null;
	return buildSpayd({
		iban: invoice.iban || deriveIban(settings),
		amountMinor: outstandingMinor(invoice),
		currency: invoice.currency,
		variableSymbol: invoice.variableSymbol,
		constantSymbol: invoice.constantSymbol,
		specificSymbol: invoice.specificSymbol,
		message: invoice.number ? `Faktura ${invoice.number}` : "Faktura",
		dueDate: invoice.dueDate,
	});
}

/* ------------------------------------------------------------------- ISDOC */

const xmlEscape = (value: string): string =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type PartyLike = { name: string; ico: string; dic: string; street: string; city: string; zip: string; country: string; email?: string };

function isdocParty(tag: string, party: PartyLike, vatPayer: boolean): string {
	const lines = [`<${tag}><Party>`];
	if (party.ico) lines.push(`<PartyIdentification><ID>${xmlEscape(party.ico)}</ID></PartyIdentification>`);
	lines.push(`<PartyName><Name>${xmlEscape(party.name)}</Name></PartyName>`);
	lines.push(
		"<PostalAddress>" +
			`<StreetName>${xmlEscape(party.street)}</StreetName>` +
			`<CityName>${xmlEscape(party.city)}</CityName>` +
			`<PostalZone>${xmlEscape(party.zip)}</PostalZone>` +
			`<Country><IdentificationCode>${xmlEscape(party.country || "CZ")}</IdentificationCode><Name>${xmlEscape(party.country || "CZ")}</Name></Country>` +
			"</PostalAddress>",
	);
	if (vatPayer && party.dic) {
		lines.push(`<PartyTaxScheme><CompanyID>${xmlEscape(party.dic)}</CompanyID><TaxScheme>VAT</TaxScheme></PartyTaxScheme>`);
	}
	if (party.email) lines.push(`<Contact><ElectronicMail>${xmlEscape(party.email)}</ElectronicMail></Contact>`);
	lines.push(`</Party></${tag}>`);
	return lines.join("");
}

/**
 * ISDOC 6.0.1 XML for one invoice (the Czech e-invoice format accountants
 * import). Direction-aware: for a received invoice the partner is the
 * supplier. Amounts come from the stored totals, so the XML always matches
 * what the UI shows to the haléř.
 */
export function buildIsdoc(invoice: Invoice, settings: AccountingSettings): string {
	const totals = computeInvoiceTotals(invoice.items, {
		vatPayer: settings.vatPayer,
		roundTotalToWhole: invoice.roundingMinor !== 0,
	});
	const own: PartyLike = {
		name: settings.name, ico: settings.ico, dic: settings.dic,
		street: settings.street, city: settings.city, zip: settings.zip,
		country: settings.country, email: settings.email,
	};
	const supplier = invoice.direction === "issued" ? own : invoice.partner;
	const customer = invoice.direction === "issued" ? invoice.partner : own;
	const amount = minorToDecimalString;
	// Payment details name the supplier's account: ours for an issued
	// invoice; a received invoice does not store the supplier's account, so
	// it exports due date + symbols only rather than our own account.
	const bank = invoice.direction === "issued"
		? parseCzBankAccount(invoice.bankAccount || settings.bankAccount)
		: null;
	const paymentMethodCode = invoice.paymentMethod === "cash" ? "10" : invoice.paymentMethod === "card" ? "48" : "42";

	const taxSubTotals = totals.vatGroups.map((group) =>
		"<TaxSubTotal>" +
			`<TaxableAmount>${amount(group.netMinor)}</TaxableAmount>` +
			`<TaxAmount>${amount(group.vatMinor)}</TaxAmount>` +
			`<TaxInclusiveAmount>${amount(group.grossMinor)}</TaxInclusiveAmount>` +
			`<AlreadyClaimedTaxableAmount>0.00</AlreadyClaimedTaxableAmount>` +
			`<AlreadyClaimedTaxAmount>0.00</AlreadyClaimedTaxAmount>` +
			`<AlreadyClaimedTaxInclusiveAmount>0.00</AlreadyClaimedTaxInclusiveAmount>` +
			`<DifferenceTaxableAmount>${amount(group.netMinor)}</DifferenceTaxableAmount>` +
			`<DifferenceTaxAmount>${amount(group.vatMinor)}</DifferenceTaxAmount>` +
			`<DifferenceTaxInclusiveAmount>${amount(group.grossMinor)}</DifferenceTaxInclusiveAmount>` +
			`<TaxCategory><Percent>${formatVatRateBps(group.vatRateBps)}</Percent><VATCalculationMethod>0</VATCalculationMethod></TaxCategory>` +
			"</TaxSubTotal>",
	).join("");

	const lines = totals.lines.map((line, index) => {
		const unitPriceGross = line.quantityMilli !== 0
			? Number(divRoundHalfUp(BigInt(line.grossMinor) * 1000n, BigInt(line.quantityMilli)))
			: line.unitPriceMinor;
		return "<InvoiceLine>" +
			`<ID>${index + 1}</ID>` +
			`<InvoicedQuantity unitCode="${xmlEscape(line.unit || "ks")}">${formatQuantityMilli(line.quantityMilli)}</InvoicedQuantity>` +
			`<LineExtensionAmount>${amount(line.netMinor)}</LineExtensionAmount>` +
			`<LineExtensionAmountTaxInclusive>${amount(line.grossMinor)}</LineExtensionAmountTaxInclusive>` +
			`<LineExtensionTaxAmount>${amount(line.vatMinor)}</LineExtensionTaxAmount>` +
			`<UnitPrice>${amount(line.unitPriceMinor)}</UnitPrice>` +
			`<UnitPriceTaxInclusive>${amount(unitPriceGross)}</UnitPriceTaxInclusive>` +
			`<ClassifiedTaxCategory><Percent>${formatVatRateBps(line.vatRateBps)}</Percent><VATCalculationMethod>0</VATCalculationMethod></ClassifiedTaxCategory>` +
			`<Item><Description>${xmlEscape(line.description)}</Description></Item>` +
			"</InvoiceLine>";
	}).join("");

	const paymentDetails = invoice.paymentMethod === "transfer"
		? "<Details>" +
			`<PaymentDueDate>${invoice.dueDate}</PaymentDueDate>` +
			(bank ? `<ID>${xmlEscape((bank.prefix ? `${bank.prefix}-` : "") + bank.account)}</ID><BankCode>${bank.bankCode}</BankCode>` : "") +
			(invoice.direction === "issued" && invoice.iban ? `<IBAN>${xmlEscape(normalizeIban(invoice.iban))}</IBAN>` : "") +
			(invoice.direction === "issued" && settings.swift ? `<BIC>${xmlEscape(settings.swift)}</BIC>` : "") +
			(invoice.variableSymbol ? `<VariableSymbol>${invoice.variableSymbol}</VariableSymbol>` : "") +
			(invoice.constantSymbol ? `<ConstantSymbol>${invoice.constantSymbol}</ConstantSymbol>` : "") +
			(invoice.specificSymbol ? `<SpecificSymbol>${invoice.specificSymbol}</SpecificSymbol>` : "") +
			"</Details>"
		: `<Details><PaymentDueDate>${invoice.dueDate}</PaymentDueDate></Details>`;

	return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="http://isdoc.cz/namespace/2013" version="6.0.1">
<DocumentType>1</DocumentType>
<ID>${xmlEscape(invoice.number || invoice.id)}</ID>
<UUID>${xmlEscape(invoice.id)}</UUID>
<IssuingSystem>OpenAccounting</IssuingSystem>
<IssueDate>${invoice.issueDate}</IssueDate>
<TaxPointDate>${invoice.taxableDate || invoice.issueDate}</TaxPointDate>
<VATApplicable>${settings.vatPayer ? "true" : "false"}</VATApplicable>
${invoice.note ? `<Note>${xmlEscape(invoice.note)}</Note>\n` : ""}<LocalCurrencyCode>${xmlEscape(invoice.currency)}</LocalCurrencyCode>
<CurrRate>1</CurrRate>
<RefCurrRate>1</RefCurrRate>
${isdocParty("AccountingSupplierParty", supplier, settings.vatPayer)}
${isdocParty("AccountingCustomerParty", customer, settings.vatPayer)}
<InvoiceLines>${lines}</InvoiceLines>
<TaxTotal>${taxSubTotals}<TaxAmount>${amount(totals.vatMinor)}</TaxAmount></TaxTotal>
<LegalMonetaryTotal><TaxExclusiveAmount>${amount(totals.netMinor)}</TaxExclusiveAmount><TaxInclusiveAmount>${amount(totals.grossMinor)}</TaxInclusiveAmount><AlreadyClaimedTaxExclusiveAmount>0.00</AlreadyClaimedTaxExclusiveAmount><AlreadyClaimedTaxInclusiveAmount>0.00</AlreadyClaimedTaxInclusiveAmount><DifferenceTaxExclusiveAmount>${amount(totals.netMinor)}</DifferenceTaxExclusiveAmount><DifferenceTaxInclusiveAmount>${amount(totals.grossMinor)}</DifferenceTaxInclusiveAmount><PayableRoundingAmount>${amount(invoice.roundingMinor)}</PayableRoundingAmount><PaidDepositsAmount>0.00</PaidDepositsAmount><PayableAmount>${amount(invoice.totalMinor)}</PayableAmount></LegalMonetaryTotal>
<PaymentMeans><Payment><PaidAmount>${amount(invoice.totalMinor)}</PaidAmount><PaymentMethodCode>${paymentMethodCode}</PaymentMethodCode>${paymentDetails}</Payment></PaymentMeans>
</Invoice>
`;
}

/* --------------------------------------------------------------------- CSV */

const csvCell = (value: string | number): string => {
	const text = String(value);
	return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Semicolon CSV with a BOM: what Czech Excel/accounting imports expect. */
export function invoicesToCsv(invoices: Invoice[], today: string): string {
	const header = [
		"direction", "number", "status", "issue_date", "taxable_date", "due_date", "partner_name",
		"partner_ico", "partner_dic", "currency", "net", "vat", "rounding", "total", "paid", "outstanding",
		"variable_symbol", "payment_method",
	];
	const rows = invoices.map((invoice) => [
		invoice.direction, invoice.number, effectiveStatus(invoice, today), invoice.issueDate,
		invoice.taxableDate, invoice.dueDate, invoice.partner.name, invoice.partner.ico, invoice.partner.dic,
		invoice.currency, minorToDecimalString(invoice.netMinor), minorToDecimalString(invoice.vatMinor),
		minorToDecimalString(invoice.roundingMinor), minorToDecimalString(invoice.totalMinor),
		minorToDecimalString(invoice.paidMinor), minorToDecimalString(outstandingMinor(invoice)),
		invoice.variableSymbol, invoice.paymentMethod,
	].map(csvCell).join(";"));
	return `﻿${[header.join(";"), ...rows].join("\r\n")}\r\n`;
}

export function transactionsToCsv(transactions: AccountingTransaction[]): string {
	const header = ["date", "kind", "description", "category", "partner", "amount", "vat_rate_percent", "vat", "invoice_id"];
	const rows = transactions.map((tx) => [
		tx.date, tx.kind, tx.description, tx.category, tx.partnerName,
		minorToDecimalString(tx.amountMinor),
		tx.vatRateBps === null ? "" : formatVatRateBps(tx.vatRateBps),
		minorToDecimalString(tx.vatMinor), tx.invoiceId ?? "",
	].map(csvCell).join(";"));
	return `﻿${[header.join(";"), ...rows].join("\r\n")}\r\n`;
}

/* ---------------------------------------------------------------- overview */

export type AccountingOverview = {
	currency: string;
	receivablesMinor: number;
	receivablesCount: number;
	payablesMinor: number;
	payablesCount: number;
	overdueMinor: number;
	overdueCount: number;
	dueSoonMinor: number;
	dueSoonCount: number;
	incomeMonthMinor: number;
	expenseMonthMinor: number;
	incomeYearMinor: number;
	expenseYearMinor: number;
	/** Output VAT (issued) − input VAT (received) for the current month/year, tax documents only. */
	vatMonthMinor: number;
	vatYearMinor: number;
	draftCount: number;
};

export function summarizeAccounting(
	invoices: Invoice[],
	transactions: AccountingTransaction[],
	today: string,
	currency: string,
): AccountingOverview {
	const month = today.slice(0, 7);
	const year = today.slice(0, 4);
	const overview: AccountingOverview = {
		currency,
		receivablesMinor: 0, receivablesCount: 0,
		payablesMinor: 0, payablesCount: 0,
		overdueMinor: 0, overdueCount: 0,
		dueSoonMinor: 0, dueSoonCount: 0,
		incomeMonthMinor: 0, expenseMonthMinor: 0,
		incomeYearMinor: 0, expenseYearMinor: 0,
		vatMonthMinor: 0, vatYearMinor: 0,
		draftCount: 0,
	};
	for (const invoice of invoices) {
		if (invoice.status === "draft") overview.draftCount += 1;
		if (invoice.status === "issued") {
			const outstanding = outstandingMinor(invoice);
			if (invoice.direction === "issued") {
				overview.receivablesMinor += outstanding;
				overview.receivablesCount += 1;
				if (invoice.dueDate < today) {
					overview.overdueMinor += outstanding;
					overview.overdueCount += 1;
				} else if (daysBetween(today, invoice.dueDate) <= 7) {
					overview.dueSoonMinor += outstanding;
					overview.dueSoonCount += 1;
				}
			} else {
				overview.payablesMinor += outstanding;
				overview.payablesCount += 1;
			}
		}
		if (invoice.status === "issued" || invoice.status === "paid") {
			const signedVat = invoice.direction === "issued" ? invoice.vatMinor : -invoice.vatMinor;
			if (invoice.taxableDate.startsWith(month)) overview.vatMonthMinor += signedVat;
			if (invoice.taxableDate.startsWith(year)) overview.vatYearMinor += signedVat;
		}
	}
	for (const tx of transactions) {
		if (tx.date.startsWith(month)) {
			if (tx.kind === "income") overview.incomeMonthMinor += tx.amountMinor;
			else overview.expenseMonthMinor += tx.amountMinor;
		}
		if (tx.date.startsWith(year)) {
			if (tx.kind === "income") overview.incomeYearMinor += tx.amountMinor;
			else overview.expenseYearMinor += tx.amountMinor;
		}
	}
	return overview;
}

/* ---------------------------------------------------------------- reminder */

/**
 * Manual reminder seam: builds the reminder text for the user to send
 * themselves (mail/chat). OpenAccounting never sends it on its own.
 */
export function buildReminderText(invoice: Invoice, settings: AccountingSettings, today: string, locale: "cs" | "en"): string {
	const amount = formatMinor(outstandingMinor(invoice), invoice.currency, locale === "cs" ? "cs-CZ" : "en-GB");
	const overdueDays = Math.max(0, daysBetween(invoice.dueDate, today));
	if (locale === "cs") {
		return [
			`Dobrý den,`,
			``,
			`dovolujeme si připomenout fakturu ${invoice.number} na částku ${amount}, splatnou ${invoice.dueDate}` +
				(overdueDays > 0 ? ` (po splatnosti ${overdueDays} dní)` : "") + `.`,
			invoice.variableSymbol ? `Variabilní symbol: ${invoice.variableSymbol}.` : "",
			`Pokud jste již zaplatili, považujte tuto zprávu za bezpředmětnou.`,
			``,
			`Děkujeme,`,
			settings.name || "",
		].filter((line) => line !== "").join("\n");
	}
	return [
		`Hello,`,
		``,
		`this is a reminder about invoice ${invoice.number} for ${amount}, due ${invoice.dueDate}` +
			(overdueDays > 0 ? ` (${overdueDays} days overdue)` : "") + `.`,
		invoice.variableSymbol ? `Variable symbol: ${invoice.variableSymbol}.` : "",
		`If you have already paid, please disregard this message.`,
		``,
		`Thank you,`,
		settings.name || "",
	].filter((line) => line !== "").join("\n");
}
