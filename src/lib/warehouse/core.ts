/*
 * OpenWarehouse core model (pure, no imports, so node:test can load it
 * directly and the client page can reuse the same validation/barcode logic).
 *
 * Quantities are integer milli-units (1 unit = 1000) and prices integer
 * cents, so stock and money never go through binary floats. Units decide
 * whether a quantity must be whole (pcs, pack) or may carry up to three
 * decimals (kg, l, m).
 *
 * Stock lives per item x warehouse x location x batch x expiry. Every
 * change is an immutable movement (the ledger); the stock table is the
 * materialised sum of the ledger and is only ever written together with a
 * movement row.
 */

export const WAREHOUSE_UNITS = ["pcs", "pack", "kg", "l", "m"] as const;
export type WarehouseUnit = (typeof WAREHOUSE_UNITS)[number];
const INTEGER_UNITS: ReadonlySet<string> = new Set(["pcs", "pack"]);
export const unitIsInteger = (unit: string) => INTEGER_UNITS.has(unit);

export const MOVEMENT_KINDS = ["receipt", "issue", "correction", "transfer_out", "transfer_in", "stocktake"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];
/** Kinds a person may record directly; transfer/stocktake rows come from those flows. */
export const MANUAL_MOVEMENT_KINDS = ["receipt", "issue", "correction"] as const;

export const TRANSFER_STATUSES = ["draft", "sent", "received", "cancelled"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];
export const STOCKTAKE_STATUSES = ["counting", "approved", "cancelled"] as const;
export type StocktakeStatus = (typeof STOCKTAKE_STATUSES)[number];

/** Warehouse roles on top of the workspace role: admin > manager > keeper > reader. */
export const WAREHOUSE_ROLES = ["keeper", "manager"] as const;
export type WarehouseRole = (typeof WAREHOUSE_ROLES)[number];
export type WarehouseAccess = "admin" | "manager" | "keeper" | "reader";
const ACCESS_RANK: Record<WarehouseAccess, number> = { reader: 1, keeper: 2, manager: 3, admin: 4 };
export const warehouseAccessAtLeast = (access: WarehouseAccess, minimum: WarehouseAccess) =>
	ACCESS_RANK[access] >= ACCESS_RANK[minimum];
/** Readers see stock; keepers record movements/transfers/counts; managers also maintain master data and approve stocktakes; admins also assign roles. */
export const canWriteStock = (access: WarehouseAccess) => warehouseAccessAtLeast(access, "keeper");
export const canManageWarehouse = (access: WarehouseAccess) => warehouseAccessAtLeast(access, "manager");

export const WAREHOUSE_LIMITS = {
	warehouses: 100,
	locationsPerWarehouse: 2000,
	items: 20000,
	itemsPerQuery: 500,
	stockRowsPerQuery: 1000,
	movementsPerQuery: 500,
	transferLines: 200,
	transfersPerQuery: 200,
	stocktakesPerQuery: 100,
	csvImportRows: 5000,
	nameLength: 200,
	codeLength: 64,
	textLength: 2000,
	/** Milli-units: 10^12 = a billion whole units, far beyond any real shelf. */
	maxQtyMilli: 1_000_000_000_000,
	maxPriceCents: 1_000_000_000_00,
	staleDaysDefault: 90,
	expiryWarnDaysDefault: 30,
} as const;

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): Result<never> => ({ ok: false, error });
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function cleanName(value: unknown, what = "Name"): Result<string> {
	if (typeof value !== "string") return fail(`${what} is required`);
	const name = value.trim();
	if (!name) return fail(`${what} is required`);
	if (name.length > WAREHOUSE_LIMITS.nameLength) return fail(`${what} is too long`);
	return { ok: true, value: name };
}

export function cleanOptionalText(value: unknown, what: string, max: number = WAREHOUSE_LIMITS.textLength): Result<string> {
	if (value === undefined || value === null) return { ok: true, value: "" };
	if (typeof value !== "string") return fail(`${what} must be text`);
	const text = value.trim();
	if (text.length > max) return fail(`${what} is too long`);
	return { ok: true, value: text };
}

/** Internal codes (SKU, warehouse/location code): printable, no spaces, stored as typed. */
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
export function cleanCode(value: unknown, what = "Code"): Result<string> {
	if (typeof value !== "string") return fail(`${what} is required`);
	const code = value.trim();
	if (!code) return fail(`${what} is required`);
	if (code.length > WAREHOUSE_LIMITS.codeLength) return fail(`${what} is too long`);
	if (!CODE_RE.test(code)) return fail(`${what} may only contain letters, digits and . _ / - and must not contain spaces`);
	return { ok: true, value: code };
}

/* ------------------------------------------------------------------ EAN-13 */

export function ean13CheckDigit(first12: string): number {
	let sum = 0;
	for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
	return (10 - (sum % 10)) % 10;
}

export function isValidEan13(value: string): boolean {
	return /^\d{13}$/.test(value) && ean13CheckDigit(value.slice(0, 12)) === Number(value[12]);
}

/** Normalise an EAN typed/scanned by a person: spaces and dashes are dropped. Empty = no EAN. */
export function cleanEan(value: unknown): Result<string | null> {
	if (value === undefined || value === null) return { ok: true, value: null };
	if (typeof value !== "string") return fail("EAN must be text");
	const digits = value.replace(/[\s-]/g, "");
	if (!digits) return { ok: true, value: null };
	if (!/^\d{13}$/.test(digits)) return fail("EAN must be 13 digits (EAN-13)");
	if (!isValidEan13(digits)) return fail("EAN check digit does not match — check the code");
	return { ok: true, value: digits };
}

/* ---------------------------------------------------------------- barcodes */

/** One bar run: [isBar, widthInModules]. Renderers scale modules to pixels. */
export type BarcodeRun = [boolean, number];

const EAN_L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const EAN_G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const EAN_R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

function runsFromBits(bits: string): BarcodeRun[] {
	const runs: BarcodeRun[] = [];
	for (const bit of bits) {
		const bar = bit === "1";
		const last = runs[runs.length - 1];
		if (last && last[0] === bar) last[1] += 1;
		else runs.push([bar, 1]);
	}
	return runs;
}

/** EAN-13 bar runs (95 modules) for a valid EAN-13, or null. */
export function ean13Runs(ean: string): BarcodeRun[] | null {
	if (!isValidEan13(ean)) return null;
	const parity = EAN_PARITY[Number(ean[0])];
	let bits = "101";
	for (let i = 0; i < 6; i++) {
		const digit = Number(ean[1 + i]);
		bits += parity[i] === "L" ? EAN_L[digit] : EAN_G[digit];
	}
	bits += "01010";
	for (let i = 0; i < 6; i++) bits += EAN_R[Number(ean[7 + i])];
	bits += "101";
	return runsFromBits(bits);
}

/*
 * Code 128 symbol widths (bar, space, bar, space, bar, space), values 0-106.
 * Every pattern sums to 11 modules except the stop symbol (13). Subset B
 * covers printable ASCII 32-126 as value = charCode - 32, which is what
 * internal SKUs need on labels.
 */
export const CODE128_PATTERNS = [
	"212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
	"221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
	"221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
	"212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
	"231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
	"231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
	"314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
	"112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
	"111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
	"214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
	"114131", "311141", "411131", "211412", "211214", "211232", "2331112",
] as const;

export function code128Checksum(text: string): number {
	let sum = 104; // Start B
	for (let i = 0; i < text.length; i++) sum += (i + 1) * (text.charCodeAt(i) - 32);
	return sum % 103;
}

/** Code 128 (subset B) bar runs for printable ASCII, or null for anything else. */
export function code128Runs(text: string): BarcodeRun[] | null {
	if (!text || text.length > 64) return null;
	for (const char of text) {
		const code = char.charCodeAt(0);
		if (code < 32 || code > 126) return null;
	}
	const values = [104, ...[...text].map((char) => char.charCodeAt(0) - 32), code128Checksum(text), 106];
	const runs: BarcodeRun[] = [];
	for (const value of values) {
		const pattern = CODE128_PATTERNS[value];
		for (let i = 0; i < pattern.length; i++) runs.push([i % 2 === 0, Number(pattern[i])]);
	}
	return runs;
}

/** The barcode printed for an item: its EAN-13 when it has one, else Code 128 of the internal SKU. */
export function itemBarcode(item: { sku: string; ean: string | null }): { kind: "ean13" | "code128"; text: string; runs: BarcodeRun[] } | null {
	if (item.ean) {
		const runs = ean13Runs(item.ean);
		if (runs) return { kind: "ean13", text: item.ean, runs };
	}
	const runs = code128Runs(item.sku);
	return runs ? { kind: "code128", text: item.sku, runs } : null;
}

/** SVG path for bar runs at a given module width/height (quiet zones are the caller's padding). */
export function barcodeSvgPath(runs: BarcodeRun[], moduleWidth = 2, height = 64): { path: string; width: number } {
	let x = 0;
	let path = "";
	for (const [bar, modules] of runs) {
		const width = modules * moduleWidth;
		if (bar) path += `M${x} 0h${width}v${height}h-${width}z`;
		x += width;
	}
	return { path, width: x };
}

/* -------------------------------------------------------- quantities/money */

/**
 * Parse a quantity typed by a person ("12", "1,5", 2.25) into integer
 * milli-units. Whole-unit items reject fractions; nothing is ever rounded
 * silently — more than three decimals is an error, not a float.
 */
export function parseQtyMilli(value: unknown, unit: string, what = "Quantity"): Result<number> {
	let text: string;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) return fail(`${what} must be a number`);
		text = String(value);
	} else if (typeof value === "string") {
		text = value.trim().replace(/\s/g, "").replace(",", ".");
	} else {
		return fail(`${what} is required`);
	}
	const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
	if (!match) return fail(`${what} must be a number`);
	const [, sign, whole, fraction = ""] = match;
	if (fraction.length > 3) return fail(`${what} may have at most three decimal places`);
	if (unitIsInteger(unit) && fraction && Number(fraction) !== 0) {
		return fail(`${what} must be a whole number for unit "${unit}"`);
	}
	const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, "0") || "0");
	if (!Number.isSafeInteger(milli) || milli > WAREHOUSE_LIMITS.maxQtyMilli) return fail(`${what} is too large`);
	return { ok: true, value: sign === "-" ? -milli : milli };
}

/** Milli-units back to a plain decimal string ("1500" -> "1.5"), for CSV and inputs. */
export function formatQtyMilli(milli: number): string {
	const sign = milli < 0 ? "-" : "";
	const abs = Math.abs(Math.trunc(milli));
	const whole = Math.floor(abs / 1000);
	const fraction = String(abs % 1000).padStart(3, "0").replace(/0+$/, "");
	return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

/** Parse a price ("199,90") into integer cents; empty means no price tracked. */
export function parsePriceCents(value: unknown): Result<number | null> {
	if (value === undefined || value === null || value === "") return { ok: true, value: null };
	let text: string;
	if (typeof value === "number") {
		if (!Number.isFinite(value)) return fail("Price must be a number");
		text = String(value);
	} else if (typeof value === "string") {
		text = value.trim().replace(/\s/g, "").replace(",", ".");
	} else {
		return fail("Price must be a number");
	}
	const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
	if (!match) return fail("Price must be a non-negative number");
	const [, whole, fraction = ""] = match;
	if (fraction.length > 2) return fail("Price may have at most two decimal places");
	const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0") || "0");
	if (!Number.isSafeInteger(cents) || cents > WAREHOUSE_LIMITS.maxPriceCents) return fail("Price is too large");
	return { ok: true, value: cents };
}

export function formatPriceCents(cents: number | null): string {
	if (cents === null) return "";
	return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateValue(value: string): boolean {
	if (!DATE_RE.test(value)) return false;
	const [y, m, d] = value.split("-").map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function cleanExpiry(value: unknown): Result<string> {
	if (value === undefined || value === null || value === "") return { ok: true, value: "" };
	if (typeof value !== "string" || !isValidDateValue(value.trim())) return fail("Expiry must be a date (YYYY-MM-DD)");
	return { ok: true, value: value.trim() };
}

/* ------------------------------------------------------------ input shapes */

export type WarehouseInput = { code: string; name: string; description: string; address: string };
export function validateWarehouseInput(input: unknown): Result<WarehouseInput> {
	if (!isRecord(input)) return fail("Warehouse must be an object");
	const code = cleanCode(input.code, "Warehouse code");
	if (!code.ok) return code;
	const name = cleanName(input.name, "Warehouse name");
	if (!name.ok) return name;
	const description = cleanOptionalText(input.description, "Description");
	if (!description.ok) return description;
	const address = cleanOptionalText(input.address, "Address", 500);
	if (!address.ok) return address;
	return { ok: true, value: { code: code.value, name: name.value, description: description.value, address: address.value } };
}

export type LocationInput = { code: string; name: string; zone: string; rack: string; shelf: string; bin: string };
export function validateLocationInput(input: unknown): Result<LocationInput> {
	if (!isRecord(input)) return fail("Location must be an object");
	const code = cleanCode(input.code, "Location code");
	if (!code.ok) return code;
	const name = cleanOptionalText(input.name, "Location name", WAREHOUSE_LIMITS.nameLength);
	if (!name.ok) return name;
	const parts: Record<string, string> = {};
	for (const key of ["zone", "rack", "shelf", "bin"] as const) {
		const part = cleanOptionalText(input[key], key, 64);
		if (!part.ok) return part;
		parts[key] = part.value;
	}
	return {
		ok: true,
		value: { code: code.value, name: name.value, zone: parts.zone, rack: parts.rack, shelf: parts.shelf, bin: parts.bin },
	};
}

/** "A / R3 / S2 / B7" from whichever parts are set; the code stays the identifier. */
export function locationLabel(location: { code: string; zone: string; rack: string; shelf: string; bin: string }): string {
	const parts = [location.zone, location.rack, location.shelf, location.bin].filter(Boolean);
	return parts.length ? `${location.code} (${parts.join(" / ")})` : location.code;
}

export type ItemInput = {
	sku: string;
	name: string;
	description: string;
	ean: string | null;
	barcode: string;
	unit: WarehouseUnit;
	minStockMilli: number;
	priceCents: number | null;
	currency: string;
	trackBatch: boolean;
	/** Free seam to other modules, e.g. "crm:company/123" or "accounting:item/9". Never a hard dependency. */
	externalRef: string;
};

export function validateItemInput(input: unknown): Result<ItemInput> {
	if (!isRecord(input)) return fail("Item must be an object");
	const sku = cleanCode(input.sku, "SKU (internal code)");
	if (!sku.ok) return sku;
	const name = cleanName(input.name, "Item name");
	if (!name.ok) return name;
	const description = cleanOptionalText(input.description, "Description");
	if (!description.ok) return description;
	const ean = cleanEan(input.ean);
	if (!ean.ok) return ean;
	const barcode = cleanOptionalText(input.barcode, "Barcode", 64);
	if (!barcode.ok) return barcode;
	// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
	if (barcode.value && /[\s\u0000-\u001f\u007f]/.test(barcode.value)) return fail("Barcode must not contain spaces");
	const unit = typeof input.unit === "string" && input.unit ? input.unit : "pcs";
	if (!(WAREHOUSE_UNITS as readonly string[]).includes(unit)) {
		return fail(`Unit must be one of: ${WAREHOUSE_UNITS.join(", ")}`);
	}
	const minStock = input.minStock === undefined || input.minStock === "" ? { ok: true as const, value: 0 } : parseQtyMilli(input.minStock, unit, "Minimum stock");
	if (!minStock.ok) return minStock;
	if (minStock.value < 0) return fail("Minimum stock must not be negative");
	const price = parsePriceCents(input.price);
	if (!price.ok) return price;
	const currencyRaw = typeof input.currency === "string" && input.currency.trim() ? input.currency.trim().toUpperCase() : "CZK";
	if (!/^[A-Z]{3}$/.test(currencyRaw)) return fail("Currency must be a three-letter code");
	const externalRef = cleanOptionalText(input.externalRef, "External reference", 200);
	if (!externalRef.ok) return externalRef;
	return {
		ok: true,
		value: {
			sku: sku.value,
			name: name.value,
			description: description.value,
			ean: ean.value,
			barcode: barcode.value,
			unit: unit as WarehouseUnit,
			minStockMilli: minStock.value,
			priceCents: price.value,
			currency: currencyRaw,
			trackBatch: input.trackBatch === true || input.trackBatch === 1 || input.trackBatch === "1" || input.trackBatch === "true",
			externalRef: externalRef.value,
		},
	};
}

export type MovementInput = {
	itemId: string;
	warehouseId: string;
	locationId: string;
	batch: string;
	expiryDate: string;
	kind: (typeof MANUAL_MOVEMENT_KINDS)[number];
	/** Signed milli-units: receipt/correction may be either sign as typed, issue is stored negative. */
	qtyMilli: number;
	reason: string;
};

/**
 * A manual movement as typed: receipt and issue take a positive quantity
 * (the kind gives the sign), a correction takes the signed delta itself.
 * Stock may never go below zero — that check needs the current balance and
 * lives in the service.
 */
export function validateMovementInput(input: unknown, unit: string): Result<MovementInput> {
	if (!isRecord(input)) return fail("Movement must be an object");
	const itemId = typeof input.itemId === "string" ? input.itemId.trim() : "";
	const warehouseId = typeof input.warehouseId === "string" ? input.warehouseId.trim() : "";
	if (!itemId) return fail("Item is required");
	if (!warehouseId) return fail("Warehouse is required");
	const locationId = typeof input.locationId === "string" ? input.locationId.trim() : "";
	const kind = String(input.kind ?? "");
	if (!(MANUAL_MOVEMENT_KINDS as readonly string[]).includes(kind)) {
		return fail(`Movement kind must be one of: ${MANUAL_MOVEMENT_KINDS.join(", ")}`);
	}
	const qty = parseQtyMilli(input.qty, unit);
	if (!qty.ok) return qty;
	if (qty.value === 0) return fail("Quantity must not be zero");
	let qtyMilli = qty.value;
	if (kind === "receipt" && qtyMilli < 0) return fail("Receipt quantity must be positive");
	if (kind === "issue") {
		if (qtyMilli < 0) return fail("Issue quantity must be positive");
		qtyMilli = -qtyMilli;
	}
	const batch = cleanOptionalText(input.batch, "Batch", 64);
	if (!batch.ok) return batch;
	const expiry = cleanExpiry(input.expiryDate);
	if (!expiry.ok) return expiry;
	const reason = cleanOptionalText(input.reason, "Reason", 500);
	if (!reason.ok) return reason;
	if (kind === "correction" && !reason.value) return fail("A correction needs a reason");
	return {
		ok: true,
		value: {
			itemId, warehouseId, locationId,
			batch: batch.value, expiryDate: expiry.value,
			kind: kind as MovementInput["kind"], qtyMilli, reason: reason.value,
		},
	};
}

/* --------------------------------------------------------- state machines */

export function transferCanTransition(from: TransferStatus, action: "send" | "receive" | "cancel"): Result<TransferStatus> {
	if (action === "send") return from === "draft" ? { ok: true, value: "sent" } : fail(`A ${from} transfer cannot be sent`);
	if (action === "receive") return from === "sent" ? { ok: true, value: "received" } : fail(`A ${from} transfer cannot be received`);
	return from === "draft" || from === "sent" ? { ok: true, value: "cancelled" } : fail(`A ${from} transfer cannot be cancelled`);
}

export function stocktakeCanTransition(from: StocktakeStatus, action: "count" | "approve" | "cancel"): Result<StocktakeStatus> {
	if (action === "count") return from === "counting" ? { ok: true, value: "counting" } : fail(`A ${from} stocktake cannot be counted`);
	if (action === "approve") return from === "counting" ? { ok: true, value: "approved" } : fail(`A ${from} stocktake cannot be approved`);
	return from === "counting" ? { ok: true, value: "cancelled" } : fail(`A ${from} stocktake cannot be cancelled`);
}

/* ------------------------------------------------------------------- alerts */

export type StockAlert =
	| { kind: "low_stock"; itemId: string; sku: string; name: string; unit: string; totalMilli: number; minStockMilli: number }
	| { kind: "expiring" | "expired"; itemId: string; sku: string; name: string; warehouseId: string; batch: string; expiryDate: string; qtyMilli: number; daysLeft: number }
	| { kind: "stale"; itemId: string; sku: string; name: string; totalMilli: number; lastMovementAt: number | null; daysSince: number };

export type AlertItem = { id: string; sku: string; name: string; unit: string; minStockMilli: number; archived: boolean };
export type AlertStockRow = { itemId: string; warehouseId: string; batch: string; expiryDate: string; qtyMilli: number };

/**
 * Alerts from plain rows (the service feeds it query results): total stock
 * at or below the item minimum, batches expiring within the window (or
 * already expired) that still hold stock, and stocked items with no
 * movement for the stale window.
 */
export function computeAlerts(input: {
	items: AlertItem[];
	stock: AlertStockRow[];
	lastMovementAt: Map<string, number>;
	now: number;
	expiryWarnDays?: number;
	staleDays?: number;
}): StockAlert[] {
	const expiryWarnDays = input.expiryWarnDays ?? WAREHOUSE_LIMITS.expiryWarnDaysDefault;
	const staleDays = input.staleDays ?? WAREHOUSE_LIMITS.staleDaysDefault;
	const totals = new Map<string, number>();
	for (const row of input.stock) totals.set(row.itemId, (totals.get(row.itemId) ?? 0) + row.qtyMilli);
	const byId = new Map(input.items.map((item) => [item.id, item]));
	const alerts: StockAlert[] = [];
	for (const item of input.items) {
		if (item.archived) continue;
		const total = totals.get(item.id) ?? 0;
		if (item.minStockMilli > 0 && total <= item.minStockMilli) {
			alerts.push({ kind: "low_stock", itemId: item.id, sku: item.sku, name: item.name, unit: item.unit, totalMilli: total, minStockMilli: item.minStockMilli });
		}
		if (total > 0) {
			const last = input.lastMovementAt.get(item.id) ?? null;
			const daysSince = last === null ? Number.POSITIVE_INFINITY : Math.floor((input.now - last) / 86_400_000);
			if (daysSince >= staleDays) {
				alerts.push({ kind: "stale", itemId: item.id, sku: item.sku, name: item.name, totalMilli: total, lastMovementAt: last, daysSince: last === null ? staleDays : daysSince });
			}
		}
	}
	const today = new Date(input.now);
	const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
	for (const row of input.stock) {
		if (!row.expiryDate || row.qtyMilli <= 0) continue;
		const item = byId.get(row.itemId);
		if (!item || item.archived) continue;
		const [y, m, d] = row.expiryDate.split("-").map(Number);
		const daysLeft = Math.round((Date.UTC(y, m - 1, d) - todayUtc) / 86_400_000);
		if (daysLeft < 0) {
			alerts.push({ kind: "expired", itemId: item.id, sku: item.sku, name: item.name, warehouseId: row.warehouseId, batch: row.batch, expiryDate: row.expiryDate, qtyMilli: row.qtyMilli, daysLeft });
		} else if (daysLeft <= expiryWarnDays) {
			alerts.push({ kind: "expiring", itemId: item.id, sku: item.sku, name: item.name, warehouseId: row.warehouseId, batch: row.batch, expiryDate: row.expiryDate, qtyMilli: row.qtyMilli, daysLeft });
		}
	}
	const rank = { expired: 0, low_stock: 1, expiring: 2, stale: 3 } as const;
	return alerts.sort((a, b) => rank[a.kind] - rank[b.kind] || a.sku.localeCompare(b.sku));
}

/* ---------------------------------------------------------------------- CSV */

/** Small RFC-4180-ish parser: quotes, doubled quotes, comma or semicolon delimiter (sniffed from the header). */
export function parseCsv(text: string): string[][] {
	const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
	const delimiter = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char === '"') {
				if (text[i + 1] === '"') { cell += '"'; i++; }
				else quoted = false;
			} else cell += char;
		} else if (char === '"') quoted = true;
		else if (char === delimiter) { row.push(cell); cell = ""; }
		else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") i++;
			row.push(cell); cell = "";
			if (row.some((value) => value.trim() !== "")) rows.push(row);
			row = [];
		} else cell += char;
	}
	row.push(cell);
	if (row.some((value) => value.trim() !== "")) rows.push(row);
	return rows;
}

const csvCell = (value: string) => (/[",;\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
export const toCsv = (header: string[], rows: string[][]) =>
	[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";

export const ITEM_CSV_HEADER = ["sku", "name", "description", "ean", "barcode", "unit", "min_stock", "price", "currency", "track_batch", "external_ref"];
export const STOCK_CSV_HEADER = ["sku", "warehouse_code", "location_code", "batch", "expiry_date", "qty"];

export type CsvRowResult<T> = { rows: T[]; errors: { line: number; error: string }[] };

/** Item rows from CSV text, validated exactly like the item form. Unknown columns are refused. */
export function itemsFromCsv(text: string): Result<CsvRowResult<ItemInput>> {
	const table = parseCsv(text);
	if (table.length === 0) return fail("CSV is empty");
	const header = table[0].map((cell) => cell.trim().toLowerCase());
	for (const column of header) {
		if (!ITEM_CSV_HEADER.includes(column)) return fail(`Unknown column "${column}". Expected: ${ITEM_CSV_HEADER.join(", ")}`);
	}
	if (!header.includes("sku") || !header.includes("name")) return fail("CSV needs at least sku and name columns");
	if (table.length - 1 > WAREHOUSE_LIMITS.csvImportRows) return fail(`CSV import is limited to ${WAREHOUSE_LIMITS.csvImportRows} rows`);
	const rows: ItemInput[] = [];
	const errors: { line: number; error: string }[] = [];
	for (let i = 1; i < table.length; i++) {
		const record: Record<string, string> = {};
		header.forEach((column, index) => { record[column] = (table[i][index] ?? "").trim(); });
		const parsed = validateItemInput({
			sku: record.sku, name: record.name, description: record.description, ean: record.ean,
			barcode: record.barcode, unit: record.unit || "pcs", minStock: record.min_stock,
			price: record.price, currency: record.currency, trackBatch: record.track_batch,
			externalRef: record.external_ref,
		});
		if (parsed.ok) rows.push(parsed.value);
		else errors.push({ line: i + 1, error: parsed.error });
	}
	return { ok: true, value: { rows, errors } };
}

export type StockCsvRow = { sku: string; warehouseCode: string; locationCode: string; batch: string; expiryDate: string; qty: string };

/** Opening-stock rows from CSV; quantities stay text until the item's unit is known. */
export function stockFromCsv(text: string): Result<CsvRowResult<StockCsvRow>> {
	const table = parseCsv(text);
	if (table.length === 0) return fail("CSV is empty");
	const header = table[0].map((cell) => cell.trim().toLowerCase());
	for (const column of header) {
		if (!STOCK_CSV_HEADER.includes(column)) return fail(`Unknown column "${column}". Expected: ${STOCK_CSV_HEADER.join(", ")}`);
	}
	for (const required of ["sku", "warehouse_code", "qty"]) {
		if (!header.includes(required)) return fail(`CSV needs a ${required} column`);
	}
	if (table.length - 1 > WAREHOUSE_LIMITS.csvImportRows) return fail(`CSV import is limited to ${WAREHOUSE_LIMITS.csvImportRows} rows`);
	const rows: StockCsvRow[] = [];
	const errors: { line: number; error: string }[] = [];
	for (let i = 1; i < table.length; i++) {
		const record: Record<string, string> = {};
		header.forEach((column, index) => { record[column] = (table[i][index] ?? "").trim(); });
		const expiry = cleanExpiry(record.expiry_date);
		if (!record.sku || !record.warehouse_code || !record.qty) {
			errors.push({ line: i + 1, error: "sku, warehouse_code and qty are required" });
		} else if (!expiry.ok) {
			errors.push({ line: i + 1, error: expiry.error });
		} else {
			rows.push({
				sku: record.sku, warehouseCode: record.warehouse_code, locationCode: record.location_code ?? "",
				batch: record.batch ?? "", expiryDate: expiry.value, qty: record.qty,
			});
		}
	}
	return { ok: true, value: { rows, errors } };
}
