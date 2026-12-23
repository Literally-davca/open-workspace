/*
 * OpenTables core model (pure, no imports, so node:test can load it directly
 * and the client page can reuse the same validation/query logic).
 *
 * A base holds tables; a table holds typed fields, views and records.
 * Record values are a JSON object keyed by field id:
 *   text -> string, number -> number, date -> "YYYY-MM-DD",
 *   checkbox -> boolean, select -> choice label (string),
 *   multi_select -> string[], link -> linked record ids (string[]),
 *   attachment -> [{ id, name }] Drive items, person -> user ids (string[]).
 * Existence/access of link, attachment and person ids is checked in
 * service.ts against the DB; this file only checks shape and type rules.
 */

export const TABLE_FIELD_TYPES = [
	"text",
	"number",
	"date",
	"checkbox",
	"select",
	"multi_select",
	"link",
	"attachment",
	"person",
] as const;
export type TableFieldType = (typeof TABLE_FIELD_TYPES)[number];

export const TABLE_VIEW_KINDS = ["grid", "kanban", "calendar", "gallery"] as const;
export type TableViewKind = (typeof TABLE_VIEW_KINDS)[number];

export type TablesRole = "owner" | "editor" | "viewer";

const ROLE_RANK: Record<TablesRole, number> = { viewer: 1, editor: 2, owner: 3 };
export const tablesRoleAtLeast = (role: TablesRole | null | undefined, minimum: TablesRole) =>
	!!role && ROLE_RANK[role] >= ROLE_RANK[minimum];
export const canReadBase = (role: TablesRole | null | undefined) => tablesRoleAtLeast(role, "viewer");
export const canEditBase = (role: TablesRole | null | undefined) => tablesRoleAtLeast(role, "editor");
export const canManageBase = (role: TablesRole | null | undefined) => role === "owner";

export type TableFieldOptions = {
	/** select / multi_select choices (labels). */
	choices?: string[];
	/** link: the table in the same base whose records may be linked. */
	linkedTableId?: string;
};

export type TableField = {
	id: string;
	tableId: string;
	name: string;
	type: TableFieldType;
	options: TableFieldOptions;
	sortOrder: number;
};

export type AttachmentValue = { id: string; name: string };
export type TableValue =
	| string
	| number
	| boolean
	| string[]
	| AttachmentValue[]
	| null;
export type TableRecordValues = Record<string, TableValue>;

export type TableRecord = {
	id: string;
	tableId: string;
	values: TableRecordValues;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export type TableFilterOp =
	| "eq"
	| "ne"
	| "contains"
	| "gt"
	| "gte"
	| "lt"
	| "lte"
	| "is_empty"
	| "is_not_empty";
export const TABLE_FILTER_OPS: TableFilterOp[] = [
	"eq", "ne", "contains", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty",
];

export type TableFilter = { fieldId: string; op: TableFilterOp; value?: string | number | boolean };
export type TableSort = { fieldId: string; direction: "asc" | "desc" };

export type TableViewConfig = {
	/** kanban: select field whose choices are the columns. */
	groupFieldId?: string;
	/** calendar: date field records are placed by. */
	dateFieldId?: string;
	/** gallery: attachment field used as the card cover (optional). */
	coverFieldId?: string;
	filters: TableFilter[];
	sorts: TableSort[];
	/** grid grouping (any field; records are bucketed by its display value). */
	groupByFieldId?: string;
};

export type TableView = {
	id: string;
	tableId: string;
	name: string;
	kind: TableViewKind;
	config: TableViewConfig;
	sortOrder: number;
};

export const TABLES_LIMITS = {
	basesPerOwner: 100,
	tablesPerBase: 50,
	fieldsPerTable: 100,
	viewsPerTable: 50,
	choicesPerField: 100,
	/** Max records returned in one page; listRecords paginates with limit/offset beyond this. */
	recordsPerQuery: 1000,
	csvImportRows: 5000,
	textLength: 10_000,
	nameLength: 200,
	arrayValues: 100,
} as const;

export type RecordsPage = { limit: number; offset: number; total: number; hasMore: boolean };

/** Clamp client pagination input: limit 1..recordsPerQuery (default a full page), offset >= 0. */
export function normalizeRecordsPage(limit?: number, offset?: number): { limit: number; offset: number } {
	const cleanLimit = Number.isFinite(limit) && limit !== undefined
		? Math.min(Math.max(Math.floor(limit), 1), TABLES_LIMITS.recordsPerQuery)
		: TABLES_LIMITS.recordsPerQuery;
	const cleanOffset = Number.isFinite(offset) && offset !== undefined ? Math.max(Math.floor(offset), 0) : 0;
	return { limit: cleanLimit, offset: cleanOffset };
}

/** Slice one page out of an already filtered/sorted record list, with page metadata. */
export function paginateRecords<T>(records: T[], limit?: number, offset?: number): { records: T[]; page: RecordsPage } {
	const page = normalizeRecordsPage(limit, offset);
	const slice = records.slice(page.offset, page.offset + page.limit);
	return {
		records: slice,
		page: { ...page, total: records.length, hasMore: page.offset + slice.length < records.length },
	};
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): Result<never> => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function cleanName(value: unknown, what = "Name"): Result<string> {
	if (typeof value !== "string") return fail(`${what} is required`);
	const name = value.trim();
	if (!name) return fail(`${what} is required`);
	if (name.length > TABLES_LIMITS.nameLength) return fail(`${what} is too long`);
	return { ok: true, value: name };
}

export function validateFieldInput(
	input: unknown,
	context: { siblingNames?: string[]; tableIdsInBase?: string[]; selfTableId?: string } = {},
): Result<{ name: string; type: TableFieldType; options: TableFieldOptions }> {
	if (!isRecord(input)) return fail("Field must be an object");
	const name = cleanName(input.name, "Field name");
	if (!name.ok) return name;
	if ((context.siblingNames ?? []).some((other) => other.toLowerCase() === name.value.toLowerCase())) {
		return fail(`A field named "${name.value}" already exists in this table`);
	}
	if (!(TABLE_FIELD_TYPES as readonly string[]).includes(String(input.type))) {
		return fail(`Field type must be one of: ${TABLE_FIELD_TYPES.join(", ")}`);
	}
	const type = input.type as TableFieldType;
	const rawOptions = isRecord(input.options) ? input.options : {};
	const options: TableFieldOptions = {};
	if (type === "select" || type === "multi_select") {
		const raw = Array.isArray(rawOptions.choices) ? rawOptions.choices : [];
		const choices: string[] = [];
		for (const choice of raw) {
			if (typeof choice !== "string" || !choice.trim()) return fail("Choices must be non-empty labels");
			const label = choice.trim().slice(0, 100);
			if (!choices.includes(label)) choices.push(label);
		}
		if (choices.length === 0) return fail("A select field needs at least one choice");
		if (choices.length > TABLES_LIMITS.choicesPerField) return fail("Too many choices");
		options.choices = choices;
	}
	if (type === "link") {
		const linkedTableId = typeof rawOptions.linkedTableId === "string" ? rawOptions.linkedTableId.trim() : "";
		if (!linkedTableId) return fail("A link field needs a linked table");
		if (context.tableIdsInBase && !context.tableIdsInBase.includes(linkedTableId)) {
			return fail("The linked table must be in the same base");
		}
		options.linkedTableId = linkedTableId;
	}
	return { ok: true, value: { name: name.value, type, options } };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateValue(value: string): boolean {
	if (!DATE_RE.test(value)) return false;
	const [y, m, d] = value.split("-").map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function stringArray(value: unknown, what: string): Result<string[]> {
	if (!Array.isArray(value)) return fail(`${what} must be a list`);
	if (value.length > TABLES_LIMITS.arrayValues) return fail(`${what} has too many values`);
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || !item.trim()) return fail(`${what} values must be non-empty strings`);
		const trimmed = item.trim();
		if (!out.includes(trimmed)) out.push(trimmed);
	}
	return { ok: true, value: out };
}

/** Validate + normalise one value against its field. `null`/undefined clears the cell. */
export function validateFieldValue(field: TableField, value: unknown): Result<TableValue> {
	if (value === null || value === undefined || value === "") {
		return { ok: true, value: field.type === "checkbox" ? false : null };
	}
	switch (field.type) {
		case "text": {
			if (typeof value !== "string") return fail(`"${field.name}" must be text`);
			if (value.length > TABLES_LIMITS.textLength) return fail(`"${field.name}" is too long`);
			return { ok: true, value };
		}
		case "number": {
			const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
			if (!Number.isFinite(num)) return fail(`"${field.name}" must be a number`);
			return { ok: true, value: num };
		}
		case "date": {
			if (typeof value !== "string" || !isValidDateValue(value)) {
				return fail(`"${field.name}" must be a date (YYYY-MM-DD)`);
			}
			return { ok: true, value };
		}
		case "checkbox": {
			if (typeof value !== "boolean") return fail(`"${field.name}" must be true or false`);
			return { ok: true, value };
		}
		case "select": {
			if (typeof value !== "string" || !(field.options.choices ?? []).includes(value)) {
				return fail(`"${field.name}" must be one of: ${(field.options.choices ?? []).join(", ")}`);
			}
			return { ok: true, value };
		}
		case "multi_select": {
			const list = stringArray(value, `"${field.name}"`);
			if (!list.ok) return list;
			const bad = list.value.find((item) => !(field.options.choices ?? []).includes(item));
			if (bad) return fail(`"${field.name}" choice "${bad}" is not in the field's choices`);
			return list;
		}
		case "link":
		case "person":
			return stringArray(value, `"${field.name}"`);
		case "attachment": {
			if (!Array.isArray(value)) return fail(`"${field.name}" must be a list of Drive files`);
			if (value.length > TABLES_LIMITS.arrayValues) return fail(`"${field.name}" has too many files`);
			const out: AttachmentValue[] = [];
			for (const item of value) {
				const id = typeof item === "string" ? item : isRecord(item) && typeof item.id === "string" ? item.id : "";
				if (!id.trim()) return fail(`"${field.name}" attachments need a Drive file id`);
				if (!out.some((existing) => existing.id === id.trim())) {
					// The name is only a display snapshot; service.ts re-reads it
					// from Drive so a client cannot rename someone else's file here.
					out.push({ id: id.trim(), name: isRecord(item) && typeof item.name === "string" ? item.name.slice(0, 300) : "" });
				}
			}
			return { ok: true, value: out };
		}
	}
}

/**
 * Validate a record's values object. Unknown field ids are refused (fail
 * closed: a typo must not silently drop data). With `partial`, only the
 * given fields are returned (PATCH semantics); otherwise every field is
 * present in the result (missing cells become null/false).
 */
export function validateRecordValues(
	fields: TableField[],
	values: unknown,
	options: { partial?: boolean } = {},
): Result<TableRecordValues> {
	if (!isRecord(values)) return fail("Record values must be an object keyed by field id");
	const byId = new Map(fields.map((field) => [field.id, field]));
	for (const key of Object.keys(values)) {
		if (!byId.has(key)) return fail(`Unknown field id: ${key}`);
	}
	const out: TableRecordValues = {};
	for (const field of fields) {
		if (!(field.id in values)) {
			if (!options.partial) out[field.id] = field.type === "checkbox" ? false : null;
			continue;
		}
		const checked = validateFieldValue(field, values[field.id]);
		if (!checked.ok) return checked;
		out[field.id] = checked.value;
	}
	return { ok: true, value: out };
}

export function emptyViewConfig(): TableViewConfig {
	return { filters: [], sorts: [] };
}

export function validateViewInput(
	input: unknown,
	fields: TableField[],
): Result<{ name: string; kind: TableViewKind; config: TableViewConfig }> {
	if (!isRecord(input)) return fail("View must be an object");
	const name = cleanName(input.name, "View name");
	if (!name.ok) return name;
	if (!(TABLE_VIEW_KINDS as readonly string[]).includes(String(input.kind))) {
		return fail(`View kind must be one of: ${TABLE_VIEW_KINDS.join(", ")}`);
	}
	const kind = input.kind as TableViewKind;
	const raw = isRecord(input.config) ? input.config : {};
	const byId = new Map(fields.map((field) => [field.id, field]));
	const config = emptyViewConfig();

	const fieldRef = (key: string, types: TableFieldType[], required: boolean): Result<string | undefined> => {
		const id = typeof raw[key] === "string" && raw[key] ? (raw[key] as string) : undefined;
		if (!id) return required ? fail(`A ${kind} view needs ${key}`) : { ok: true, value: undefined };
		const field = byId.get(id);
		if (!field) return fail(`View references an unknown field (${key})`);
		if (!types.includes(field.type)) return fail(`"${field.name}" cannot be used here (needs ${types.join(" or ")})`);
		return { ok: true, value: id };
	};

	if (kind === "kanban") {
		const group = fieldRef("groupFieldId", ["select"], true);
		if (!group.ok) return group;
		config.groupFieldId = group.value;
	}
	if (kind === "calendar") {
		const date = fieldRef("dateFieldId", ["date"], true);
		if (!date.ok) return date;
		config.dateFieldId = date.value;
	}
	if (kind === "gallery") {
		const cover = fieldRef("coverFieldId", ["attachment"], false);
		if (!cover.ok) return cover;
		config.coverFieldId = cover.value;
	}
	if (raw.groupByFieldId) {
		const groupBy = fieldRef("groupByFieldId", [...TABLE_FIELD_TYPES], false);
		if (!groupBy.ok) return groupBy;
		config.groupByFieldId = groupBy.value;
	}

	const rawFilters = Array.isArray(raw.filters) ? raw.filters : [];
	if (rawFilters.length > 20) return fail("Too many filters");
	for (const rawFilter of rawFilters) {
		if (!isRecord(rawFilter)) return fail("Each filter must be an object");
		const field = typeof rawFilter.fieldId === "string" ? byId.get(rawFilter.fieldId) : undefined;
		if (!field) return fail("A filter references an unknown field");
		if (!TABLE_FILTER_OPS.includes(rawFilter.op as TableFilterOp)) return fail("Unknown filter operator");
		const op = rawFilter.op as TableFilterOp;
		const value = rawFilter.value;
		if (op !== "is_empty" && op !== "is_not_empty") {
			if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
				return fail("A filter needs a comparison value");
			}
		}
		config.filters.push({ fieldId: field.id, op, ...(value !== undefined ? { value: value as string | number | boolean } : {}) });
	}

	const rawSorts = Array.isArray(raw.sorts) ? raw.sorts : [];
	if (rawSorts.length > 5) return fail("Too many sorts");
	for (const rawSort of rawSorts) {
		if (!isRecord(rawSort)) return fail("Each sort must be an object");
		const field = typeof rawSort.fieldId === "string" ? byId.get(rawSort.fieldId) : undefined;
		if (!field) return fail("A sort references an unknown field");
		config.sorts.push({ fieldId: field.id, direction: rawSort.direction === "desc" ? "desc" : "asc" });
	}
	return { ok: true, value: { name: name.value, kind, config } };
}

/** Display text for one cell (link/person ids resolve through the optional maps). */
export function displayValue(
	field: TableField,
	value: TableValue | undefined,
	resolvers: { linked?: Record<string, string>; people?: Record<string, string> } = {},
): string {
	if (value === null || value === undefined) return "";
	switch (field.type) {
		case "checkbox":
			return value ? "✓" : "";
		case "multi_select":
			return Array.isArray(value) ? (value as string[]).join(", ") : "";
		case "link":
			return Array.isArray(value)
				? (value as string[]).map((id) => resolvers.linked?.[id] ?? id).join(", ")
				: "";
		case "person":
			return Array.isArray(value)
				? (value as string[]).map((id) => resolvers.people?.[id] ?? id).join(", ")
				: "";
		case "attachment":
			return Array.isArray(value) ? (value as AttachmentValue[]).map((file) => file.name || file.id).join(", ") : "";
		default:
			return String(value);
	}
}

/** The record's title: its first field's display value, or the id. */
export function recordTitle(
	fields: TableField[],
	record: TableRecord,
	resolvers: { linked?: Record<string, string>; people?: Record<string, string> } = {},
): string {
	const first = [...fields].sort((a, b) => a.sortOrder - b.sortOrder)[0];
	if (!first) return record.id;
	return displayValue(first, record.values[first.id], resolvers) || record.id;
}

function isEmptyValue(value: TableValue | undefined): boolean {
	return value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}

function matchesFilter(field: TableField, value: TableValue | undefined, filter: TableFilter): boolean {
	switch (filter.op) {
		case "is_empty":
			return isEmptyValue(value);
		case "is_not_empty":
			return !isEmptyValue(value);
		case "contains": {
			const needle = String(filter.value ?? "").toLowerCase();
			if (Array.isArray(value)) {
				return value.some((item) =>
					(typeof item === "string" ? item : item.name).toLowerCase().includes(needle),
				);
			}
			return String(value ?? "").toLowerCase().includes(needle);
		}
		case "eq":
		case "ne": {
			const equal = Array.isArray(value)
				? value.some((item) => (typeof item === "string" ? item : item.id) === String(filter.value))
				: value === filter.value || String(value ?? "") === String(filter.value ?? "");
			return filter.op === "eq" ? equal : !equal;
		}
		default: {
			// Ordered comparisons: numbers numerically, dates/text lexically
			// (ISO dates order correctly as strings). Empty cells never match.
			if (isEmptyValue(value) || Array.isArray(value) || typeof value === "boolean") return false;
			const left = field.type === "number" ? Number(value) : String(value);
			const right = field.type === "number" ? Number(filter.value) : String(filter.value ?? "");
			if (filter.op === "gt") return left > right;
			if (filter.op === "gte") return left >= right;
			if (filter.op === "lt") return left < right;
			return left <= right;
		}
	}
}

function compareValues(field: TableField, a: TableValue | undefined, b: TableValue | undefined): number {
	const emptyA = isEmptyValue(a);
	const emptyB = isEmptyValue(b);
	if (emptyA && emptyB) return 0;
	if (emptyA) return 1; // empties last, both directions handled by caller sign on non-empty only
	if (emptyB) return -1;
	if (field.type === "number") return Number(a) - Number(b);
	if (field.type === "checkbox") return Number(Boolean(a)) - Number(Boolean(b));
	return displayValue(field, a).localeCompare(displayValue(field, b));
}

export type TableQuery = {
	filters?: TableFilter[];
	sorts?: TableSort[];
	groupByFieldId?: string;
	search?: string;
};

export type TableQueryResult = {
	records: TableRecord[];
	groups: { key: string; label: string; records: TableRecord[] }[] | null;
};

/** Apply a view's filters/sorts/grouping (and a free-text search) to records. */
export function applyTableQuery(
	fields: TableField[],
	records: TableRecord[],
	query: TableQuery,
	resolvers: { linked?: Record<string, string>; people?: Record<string, string> } = {},
): TableQueryResult {
	const byId = new Map(fields.map((field) => [field.id, field]));
	let out = records.filter((record) =>
		(query.filters ?? []).every((filter) => {
			const field = byId.get(filter.fieldId);
			return field ? matchesFilter(field, record.values[filter.fieldId], filter) : false;
		}),
	);
	const search = query.search?.trim().toLowerCase();
	if (search) {
		out = out.filter((record) =>
			fields.some((field) => displayValue(field, record.values[field.id], resolvers).toLowerCase().includes(search)),
		);
	}
	const sorts = (query.sorts ?? []).filter((sort) => byId.has(sort.fieldId));
	if (sorts.length) {
		out = [...out].sort((a, b) => {
			for (const sort of sorts) {
				const field = byId.get(sort.fieldId)!;
				const compared = compareValues(field, a.values[sort.fieldId], b.values[sort.fieldId]);
				if (compared !== 0) {
					// Keep empties last even when descending.
					const eitherEmpty = isEmptyValue(a.values[sort.fieldId]) || isEmptyValue(b.values[sort.fieldId]);
					return eitherEmpty ? compared : sort.direction === "desc" ? -compared : compared;
				}
			}
			return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
		});
	}
	const groupField = query.groupByFieldId ? byId.get(query.groupByFieldId) : undefined;
	if (!groupField) return { records: out, groups: null };
	const buckets = new Map<string, TableRecord[]>();
	for (const record of out) {
		const label = displayValue(groupField, record.values[groupField.id], resolvers);
		const key = label || "";
		buckets.set(key, [...(buckets.get(key) ?? []), record]);
	}
	// Select groups follow the field's choice order; the empty group is last.
	const choiceOrder = groupField.options.choices ?? [];
	const groups = [...buckets.entries()]
		.sort(([a], [b]) => {
			if (a === "") return 1;
			if (b === "") return -1;
			const ia = choiceOrder.indexOf(a);
			const ib = choiceOrder.indexOf(b);
			if (ia >= 0 && ib >= 0) return ia - ib;
			return a.localeCompare(b);
		})
		.map(([key, groupRecords]) => ({ key, label: key, records: groupRecords }));
	return { records: out, groups };
}

/* --------------------------------------------------------------------- CSV */

export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	// Delimiter: semicolon when the header line uses it more (Czech Excel),
	// comma otherwise. Only the first line decides.
	const firstLine = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
	const delimiter = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ";" : ",";
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char === '"') {
				if (text[i + 1] === '"') {
					cell += '"';
					i++;
				} else quoted = false;
			} else cell += char;
		} else if (char === '"') {
			quoted = true;
		} else if (char === delimiter) {
			row.push(cell);
			cell = "";
		} else if (char === "\n" || char === "\r") {
			if (char === "\r" && text[i + 1] === "\n") i++;
			row.push(cell);
			cell = "";
			rows.push(row);
			row = [];
		} else cell += char;
	}
	if (cell !== "" || row.length) {
		row.push(cell);
		rows.push(row);
	}
	return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const csvCell = (value: string) =>
	/[",\n\r;]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

export function recordsToCsv(
	fields: TableField[],
	records: TableRecord[],
	resolvers: { linked?: Record<string, string>; people?: Record<string, string> } = {},
): string {
	const ordered = [...fields].sort((a, b) => a.sortOrder - b.sortOrder);
	const lines = [ordered.map((field) => csvCell(field.name)).join(",")];
	for (const record of records) {
		lines.push(
			ordered
				.map((field) => {
					const value = record.values[field.id];
					if (field.type === "checkbox") return value ? "true" : "false";
					if (field.type === "multi_select" || field.type === "link" || field.type === "person") {
						// IDs for link/person (re-importable), labels for multi_select.
						const items = Array.isArray(value) ? (value as string[]) : [];
						return csvCell(items.join("; "));
					}
					if (field.type === "attachment") {
						const items = Array.isArray(value) ? (value as AttachmentValue[]) : [];
						return csvCell(items.map((file) => file.name || file.id).join("; "));
					}
					return csvCell(displayValue(field, value, resolvers));
				})
				.join(","),
		);
	}
	return `${lines.join("\r\n")}\r\n`;
}

export type CsvImportResult = {
	records: TableRecordValues[];
	errors: { row: number; error: string }[];
	/** Header names that matched no field (ignored), and attachment columns (skipped). */
	ignoredColumns: string[];
};

/**
 * Map CSV rows onto fields by header name (case-insensitive). Values are
 * coerced per field type; a bad cell fails its whole row and is reported,
 * the other rows still import. Attachment columns are skipped (a CSV cannot
 * carry Drive files); link/person cells hold ids separated by ";".
 */
export function csvToRecordValues(fields: TableField[], text: string): Result<CsvImportResult> {
	const rows = parseCsv(text.replace(/^\uFEFF/, ""));
	if (rows.length === 0) return fail("The CSV file is empty");
	const [header, ...body] = rows;
	if (body.length > TABLES_LIMITS.csvImportRows) {
		return fail(`CSV import is limited to ${TABLES_LIMITS.csvImportRows} rows`);
	}
	const byName = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
	const columns: (TableField | null)[] = [];
	const ignoredColumns: string[] = [];
	for (const name of header) {
		const field = byName.get(name.trim().toLowerCase()) ?? null;
		if (!field || field.type === "attachment") ignoredColumns.push(name.trim());
		columns.push(field && field.type !== "attachment" ? field : null);
	}
	if (!columns.some(Boolean)) return fail("No CSV column matches a field name in this table");

	const records: TableRecordValues[] = [];
	const errors: { row: number; error: string }[] = [];
	body.forEach((cells, index) => {
		const values: Record<string, unknown> = {};
		columns.forEach((field, columnIndex) => {
			if (!field) return;
			const raw = (cells[columnIndex] ?? "").trim();
			if (raw === "") return;
			switch (field.type) {
				case "checkbox":
					values[field.id] = ["true", "1", "yes", "ano", "✓"].includes(raw.toLowerCase());
					break;
				case "number":
					values[field.id] = Number(raw.replace(",", "."));
					break;
				case "multi_select":
				case "link":
				case "person":
					values[field.id] = raw.split(";").map((item) => item.trim()).filter(Boolean);
					break;
				default:
					values[field.id] = raw;
			}
		});
		const checked = validateRecordValues(fields, values);
		if (checked.ok) records.push(checked.value);
		else errors.push({ row: index + 2, error: checked.error });
	});
	return { ok: true, value: { records, errors, ignoredColumns } };
}

/** Parse a stored JSON column defensively; corrupt data reads as the fallback. */
export function parseJsonColumn<T>(raw: string | null | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}
