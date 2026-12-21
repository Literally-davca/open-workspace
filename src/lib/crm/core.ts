/*
 * OpenCRM pure model: entity shapes, input validation and CSV. No DB, no
 * framework imports, so the node:test suite loads it directly (the
 * OpenTables core.ts pattern). The service layer re-validates everything
 * here; the UI validation is only a convenience.
 *
 * CRM data lives in its own ep_crm_* tables (not the OpenTables model):
 * companies, contacts, deals, tickets and activities are first-class rows
 * with typed columns. Links out to the rest of the workspace are by id only
 * (OpenContacts contact, mail message/thread, calendar event, task), never
 * a copy of that data.
 */

export const CRM_ENTITIES = ["companies", "contacts", "deals", "tickets"] as const;
export type CrmEntity = (typeof CRM_ENTITIES)[number];

export const DEAL_STAGES = ["lead", "qualified", "proposal", "negotiation", "won", "lost"] as const;
export type DealStage = (typeof DEAL_STAGES)[number];

export const TICKET_STATUSES = ["open", "pending", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const ACTIVITY_KINDS = ["note", "call", "email", "meeting", "task"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_ENTITY_TYPES = ["company", "contact", "deal", "ticket"] as const;
export type ActivityEntityType = (typeof ACTIVITY_ENTITY_TYPES)[number];

/** Workspace objects an activity can point at, by id (never copied). */
export const ACTIVITY_LINK_TYPES = ["mail_thread", "calendar_event", "task", "contact"] as const;
export type ActivityLinkType = (typeof ACTIVITY_LINK_TYPES)[number];

export type Company = {
	id: string;
	name: string;
	domain: string;
	website: string;
	industry: string;
	email: string;
	phone: string;
	address: string;
	notes: string;
	tags: string[];
	ownerId: string | null;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type CrmContact = {
	id: string;
	companyId: string | null;
	companyName: string | null;
	name: string;
	email: string;
	phone: string;
	title: string;
	notes: string;
	tags: string[];
	/** OpenContacts `contacts.id` this CRM contact is the same person as. */
	contactId: string | null;
	ownerId: string | null;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type Deal = {
	id: string;
	companyId: string | null;
	companyName: string | null;
	contactId: string | null;
	contactName: string | null;
	title: string;
	stage: DealStage;
	/** Integer minor units (haléře/cents); the UI edits major units. */
	valueMinor: number;
	currency: string;
	probability: number;
	expectedCloseDate: string | null;
	ownerId: string | null;
	assigneeId: string | null;
	notes: string;
	tags: string[];
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type Ticket = {
	id: string;
	companyId: string | null;
	companyName: string | null;
	contactId: string | null;
	contactName: string | null;
	subject: string;
	description: string;
	status: TicketStatus;
	priority: TicketPriority;
	assigneeId: string | null;
	dueAt: number | null;
	resolvedAt: number | null;
	tags: string[];
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type Activity = {
	id: string;
	entityType: ActivityEntityType;
	entityId: string;
	kind: ActivityKind;
	title: string;
	body: string;
	linkType: ActivityLinkType | null;
	linkId: string | null;
	linkUrl: string | null;
	dueAt: number | null;
	doneAt: number | null;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Validation<T> => ({ ok: true, value });
const fail = <T>(error: string): Validation<T> => ({ ok: false, error });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;

export function isValidDateString(value: string): boolean {
	if (!DATE_RE.test(value)) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Tags: trimmed, lower-cased, de-duplicated, at most 20 of at most 40 chars. */
export function normalizeTags(raw: unknown): Validation<string[]> {
	if (raw === undefined || raw === null || raw === "") return ok([]);
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[;,]/) : null;
	if (!list) return fail("tags must be a list of strings");
	const tags: string[] = [];
	for (const item of list) {
		if (typeof item !== "string") return fail("tags must be a list of strings");
		const tag = item.trim().toLowerCase();
		if (!tag) continue;
		if (!TAG_RE.test(tag)) return fail(`Invalid tag: ${item.trim().slice(0, 40)}`);
		if (!tags.includes(tag)) tags.push(tag);
	}
	if (tags.length > 20) return fail("At most 20 tags");
	return ok(tags);
}

type FieldSpec = {
	key: string;
	kind: "text" | "email" | "url" | "id" | "tags" | "int" | "date" | "enum" | "timestamp";
	required?: boolean;
	max?: number;
	min?: number;
	maxValue?: number;
	values?: readonly string[];
	default?: unknown;
};

const text = (key: string, max: number, extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, kind: "text", max, default: "", ...extra });
const idField = (key: string): FieldSpec => ({ key, kind: "id", max: 191, default: null });

export const ENTITY_FIELDS: Record<CrmEntity, FieldSpec[]> = {
	companies: [
		text("name", 200, { required: true }),
		text("domain", 253),
		text("website", 500, { kind: "url" }),
		text("industry", 120),
		text("email", 320, { kind: "email" }),
		text("phone", 60),
		text("address", 500),
		text("notes", 10000),
		{ key: "tags", kind: "tags", default: [] },
		idField("ownerId"),
	],
	contacts: [
		idField("companyId"),
		text("name", 200, { required: true }),
		text("email", 320, { kind: "email" }),
		text("phone", 60),
		text("title", 160),
		text("notes", 10000),
		{ key: "tags", kind: "tags", default: [] },
		idField("contactId"),
		idField("ownerId"),
	],
	deals: [
		idField("companyId"),
		idField("contactId"),
		text("title", 200, { required: true }),
		{ key: "stage", kind: "enum", values: DEAL_STAGES, default: "lead" },
		{ key: "valueMinor", kind: "int", min: 0, maxValue: 999_999_999_999, default: 0 },
		text("currency", 3, { default: "CZK" }),
		{ key: "probability", kind: "int", min: 0, maxValue: 100, default: 10 },
		{ key: "expectedCloseDate", kind: "date", default: null },
		idField("ownerId"),
		idField("assigneeId"),
		text("notes", 10000),
		{ key: "tags", kind: "tags", default: [] },
	],
	tickets: [
		idField("companyId"),
		idField("contactId"),
		text("subject", 300, { required: true }),
		text("description", 10000),
		{ key: "status", kind: "enum", values: TICKET_STATUSES, default: "open" },
		{ key: "priority", kind: "enum", values: TICKET_PRIORITIES, default: "normal" },
		idField("assigneeId"),
		{ key: "dueAt", kind: "timestamp", default: null },
		{ key: "tags", kind: "tags", default: [] },
	],
};

export const ACTIVITY_FIELDS: FieldSpec[] = [
	{ key: "entityType", kind: "enum", values: ACTIVITY_ENTITY_TYPES, required: true },
	{ key: "entityId", kind: "id", max: 191, required: true },
	{ key: "kind", kind: "enum", values: ACTIVITY_KINDS, default: "note" },
	text("title", 300, { required: true }),
	text("body", 10000),
	{ key: "linkType", kind: "enum", values: ACTIVITY_LINK_TYPES, default: null },
	idField("linkId"),
	text("linkUrl", 500, { default: null }),
	{ key: "dueAt", kind: "timestamp", default: null },
	{ key: "doneAt", kind: "timestamp", default: null },
];

function validateField(spec: FieldSpec, raw: unknown): Validation<unknown> {
	if (raw === undefined) return ok(undefined);
	if (raw === null || raw === "") {
		if (spec.required) return fail(`${spec.key} is required`);
		return ok(spec.kind === "text" || spec.kind === "email" || spec.kind === "url" ? "" : spec.kind === "tags" ? [] : null);
	}
	switch (spec.kind) {
		case "tags":
			return normalizeTags(raw);
		case "int": {
			const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
			if (typeof value !== "number" || !Number.isInteger(value)) return fail(`${spec.key} must be a whole number`);
			if (spec.min !== undefined && value < spec.min) return fail(`${spec.key} must be at least ${spec.min}`);
			if (spec.maxValue !== undefined && value > spec.maxValue) return fail(`${spec.key} is too large`);
			return ok(value);
		}
		case "date": {
			if (typeof raw !== "string" || !isValidDateString(raw.trim())) return fail(`${spec.key} must be a date (YYYY-MM-DD)`);
			return ok(raw.trim());
		}
		case "timestamp": {
			const value = typeof raw === "string" ? Date.parse(raw) : raw;
			if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 4102444800000) {
				return fail(`${spec.key} must be a valid date/time`);
			}
			return ok(Math.trunc(value));
		}
		case "enum": {
			if (typeof raw !== "string" || !(spec.values ?? []).includes(raw)) {
				return fail(`${spec.key} must be one of: ${(spec.values ?? []).join(", ")}`);
			}
			return ok(raw);
		}
		default: {
			if (typeof raw !== "string") return fail(`${spec.key} must be text`);
			const value = raw.trim();
			if (spec.required && !value) return fail(`${spec.key} is required`);
			if (spec.max && value.length > spec.max) return fail(`${spec.key} is too long (max ${spec.max})`);
			if (spec.kind === "email" && value && !EMAIL_RE.test(value)) return fail(`${spec.key} must be a valid email address`);
			if (spec.kind === "url" && value) {
				let parsed: URL;
				try {
					parsed = new URL(value);
				} catch {
					return fail(`${spec.key} must be a valid URL`);
				}
				if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fail(`${spec.key} must start with http:// or https://`);
			}
			if (spec.key === "currency" && value && !CURRENCY_RE.test(value.toUpperCase())) {
				return fail("currency must be a 3-letter code (e.g. CZK, EUR, USD)");
			}
			if (spec.key === "linkUrl" && value && (!value.startsWith("/") || value.startsWith("//") || value.includes("\\"))) {
				return fail("linkUrl must be an internal path starting with /");
			}
			return ok(spec.key === "currency" ? value.toUpperCase() : value);
		}
	}
}

/**
 * Validate an entity/activity payload. Full mode fills defaults and requires
 * required fields; partial mode (PATCH) keeps only the given fields. Unknown
 * keys are refused so a typo never silently drops data.
 */
export function validateInput(
	fields: FieldSpec[],
	input: unknown,
	options: { partial?: boolean } = {},
): Validation<Record<string, unknown>> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Request body must be a JSON object");
	const record = input as Record<string, unknown>;
	const known = new Set(fields.map((field) => field.key));
	for (const key of Object.keys(record)) {
		if (!known.has(key)) return fail(`Unknown field: ${key}`);
	}
	const value: Record<string, unknown> = {};
	for (const spec of fields) {
		if (!(spec.key in record) || record[spec.key] === undefined) {
			if (options.partial) continue;
			if (spec.required) return fail(`${spec.key} is required`);
			value[spec.key] = Array.isArray(spec.default) ? [...spec.default] : spec.default;
			continue;
		}
		const checked = validateField(spec, record[spec.key]);
		if (!checked.ok) return checked;
		value[spec.key] = checked.value;
	}
	// Cross-field: a link needs both halves or neither.
	if ("linkType" in value || "linkId" in value) {
		const linkType = "linkType" in value ? value.linkType : undefined;
		const linkId = "linkId" in value ? value.linkId : undefined;
		if (!options.partial && Boolean(linkType) !== Boolean(linkId)) {
			return fail("linkType and linkId must be given together");
		}
	}
	return ok(value);
}

/* --------------------------------------------------------------------- CSV */

/** Columns exported/imported per entity, in order. Ids ride along so a file re-imports onto the same relations. */
export const CSV_COLUMNS: Record<CrmEntity, string[]> = {
	companies: ["id", "name", "domain", "website", "industry", "email", "phone", "address", "notes", "tags", "ownerId"],
	contacts: ["id", "companyId", "name", "email", "phone", "title", "notes", "tags", "contactId", "ownerId"],
	deals: ["id", "companyId", "contactId", "title", "stage", "valueMinor", "currency", "probability", "expectedCloseDate", "ownerId", "assigneeId", "notes", "tags"],
	tickets: ["id", "companyId", "contactId", "subject", "description", "status", "priority", "assigneeId", "dueAt", "tags"],
};

const csvCell = (value: unknown): string => {
	const textValue = Array.isArray(value) ? value.join(";") : value === null || value === undefined ? "" : String(value);
	return /[",\n\r]/.test(textValue) ? `"${textValue.replaceAll('"', '""')}"` : textValue;
};

export function rowsToCsv(entity: CrmEntity, rows: Record<string, unknown>[]): string {
	const columns = CSV_COLUMNS[entity];
	const lines = [columns.join(",")];
	for (const row of rows) lines.push(columns.map((column) => csvCell(row[column])).join(","));
	return `${lines.join("\r\n")}\r\n`;
}

/** Minimal RFC 4180 reader; delimiter (comma/semicolon) is sniffed from the header line. */
export function parseCsv(textValue: string): string[][] {
	const firstLine = textValue.split(/\r?\n/, 1)[0] ?? "";
	const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < textValue.length; i += 1) {
		const char = textValue[i];
		if (quoted) {
			if (char === '"') {
				if (textValue[i + 1] === '"') {
					cell += '"';
					i += 1;
				} else quoted = false;
			} else cell += char;
		} else if (char === '"') quoted = true;
		else if (char === delimiter) {
			row.push(cell);
			cell = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && textValue[i + 1] === "\n") i += 1;
			row.push(cell);
			cell = "";
			if (row.some((value) => value.trim() !== "")) rows.push(row);
			row = [];
		} else cell += char;
	}
	row.push(cell);
	if (row.some((value) => value.trim() !== "")) rows.push(row);
	return rows;
}

/**
 * Map CSV text onto entity inputs. Headers match column names
 * case-insensitively; unknown columns are reported, bad rows are skipped
 * with a reason instead of failing the whole import.
 */
export function csvToInputs(
	entity: CrmEntity,
	textValue: string,
): Validation<{ inputs: Record<string, unknown>[]; errors: { row: number; error: string }[]; ignoredColumns: string[] }> {
	const rows = parseCsv(textValue.replace(/^\uFEFF/, ""));
	if (rows.length < 1) return fail("CSV is empty");
	const columns = CSV_COLUMNS[entity];
	const byLower = new Map(columns.map((column) => [column.toLowerCase(), column]));
	const header = rows[0].map((name) => name.trim());
	const mapped = header.map((name) => byLower.get(name.toLowerCase()) ?? null);
	const ignoredColumns = header.filter((name, index) => name && !mapped[index]);
	if (!mapped.some(Boolean)) return fail(`No known columns. Expected some of: ${columns.join(", ")}`);
	const inputs: Record<string, unknown>[] = [];
	const errors: { row: number; error: string }[] = [];
	for (let index = 1; index < rows.length; index += 1) {
		const raw: Record<string, unknown> = {};
		mapped.forEach((column, cellIndex) => {
			if (!column || column === "id") return;
			const cell = (rows[index][cellIndex] ?? "").trim();
			if (cell !== "") raw[column] = cell;
		});
		const checked = validateInput(ENTITY_FIELDS[entity], raw);
		if (checked.ok) inputs.push(checked.value);
		else errors.push({ row: index + 1, error: checked.error });
	}
	return ok({ inputs, errors, ignoredColumns });
}
