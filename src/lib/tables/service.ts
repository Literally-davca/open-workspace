/*
 * OpenTables service: every actor-facing operation with its permission check.
 * Routes (session UI, public link, /api/v1 API keys) and the assistant tools
 * all go through here, so viewer/editor/owner rules and reference validation
 * (linked records, Drive attachments, people) cannot drift between surfaces.
 *
 * Access model (fail-closed): a base the actor has no role on answers 404,
 * exactly like a base that does not exist. Viewers read, editors edit schema
 * and records, only the owner manages members, the public link and deletion
 * of the base itself.
 */

import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { emitAutomateModuleEvent } from "@/lib/automate/events";
import {
	applyTableQuery,
	canEditBase,
	canManageBase,
	cleanName,
	csvToRecordValues,
	emptyViewConfig,
	paginateRecords,
	parseJsonColumn,
	recordTitle,
	recordsToCsv,
	TABLES_LIMITS,
	validateFieldInput,
	validateRecordValues,
	validateViewInput,
	type TableField,
	type TableFieldOptions,
	type TableQuery,
	type TableRecord,
	type TableRecordValues,
	type TableView,
	type TableViewConfig,
	type TablesRole,
} from "./core";
import {
	ensureTablesTables,
	type BaseRow,
	type FieldRow,
	type RecordRow,
	type TableRow,
	type TablesDb,
	type ViewRow,
} from "./store";

export class TablesError extends Error {
	constructor(
		message: string,
		readonly status: number = 400,
	) {
		super(message);
	}
}

export type TablesActor = { id: string; email: string; name?: string | null };

export type BaseSummary = {
	id: string;
	name: string;
	description: string;
	ownerId: string;
	role: TablesRole;
	publicLinkEnabled: boolean;
	createdAt: number;
	updatedAt: number;
};

export type TableDetail = {
	id: string;
	baseId: string;
	name: string;
	sortOrder: number;
	fields: TableField[];
	views: TableView[];
};

export type BaseMember = { userId: string; email: string; name: string; role: "editor" | "viewer" };

const toField = (row: FieldRow): TableField => ({
	id: row.id,
	tableId: row.table_id,
	name: row.name,
	type: row.type as TableField["type"],
	options: parseJsonColumn<TableFieldOptions>(row.options_json, {}),
	sortOrder: Number(row.sort_order),
});

const toView = (row: ViewRow): TableView => ({
	id: row.id,
	tableId: row.table_id,
	name: row.name,
	kind: row.kind as TableView["kind"],
	config: { ...emptyViewConfig(), ...parseJsonColumn<Partial<TableViewConfig>>(row.config_json, {}) },
	sortOrder: Number(row.sort_order),
});

const toRecord = (row: RecordRow): TableRecord => ({
	id: row.id,
	tableId: row.table_id,
	values: parseJsonColumn<TableRecordValues>(row.values_json, {}),
	createdBy: row.created_by,
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
});

async function roleOnBase(db: TablesDb, base: BaseRow, userId: string): Promise<TablesRole | null> {
	if (base.owner_id === userId) return "owner";
	const member = await db
		.prepare("SELECT role FROM ep_tables_members WHERE base_id = ? AND user_id = ? LIMIT 1")
		.bind(base.id, userId)
		.first<{ role: string }>();
	return member?.role === "editor" ? "editor" : member ? "viewer" : null;
}

async function requireBase(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	minimum: TablesRole,
): Promise<{ base: BaseRow; role: TablesRole }> {
	await ensureTablesTables(db);
	const base = await db
		.prepare("SELECT * FROM ep_tables_bases WHERE id = ? LIMIT 1")
		.bind(baseId)
		.first<BaseRow>();
	const role = base ? await roleOnBase(db, base, actor.id) : null;
	if (!base || !role) throw new TablesError("Base not found", 404);
	const rank = { viewer: 1, editor: 2, owner: 3 } as const;
	if (rank[role] < rank[minimum]) throw new TablesError("You do not have permission to do that", 403);
	return { base, role };
}

async function tableRow(db: TablesDb, tableId: string): Promise<TableRow | null> {
	return db.prepare("SELECT * FROM ep_tables_tables WHERE id = ? LIMIT 1").bind(tableId).first<TableRow>();
}

async function requireTable(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	minimum: TablesRole,
): Promise<{ table: TableRow; base: BaseRow; role: TablesRole }> {
	await ensureTablesTables(db);
	const table = await tableRow(db, tableId);
	if (!table) throw new TablesError("Table not found", 404);
	const { base, role } = await requireBase(db, actor, table.base_id, minimum);
	return { table, base, role };
}

async function fieldsOf(db: TablesDb, tableId: string): Promise<TableField[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_tables_fields WHERE table_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT ?")
		.bind(tableId, TABLES_LIMITS.fieldsPerTable)
		.all<FieldRow>();
	return (results ?? []).map(toField);
}

async function viewsOf(db: TablesDb, tableId: string): Promise<TableView[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_tables_views WHERE table_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT ?")
		.bind(tableId, TABLES_LIMITS.viewsPerTable)
		.all<ViewRow>();
	return (results ?? []).map(toView);
}

async function tableDetail(db: TablesDb, table: TableRow): Promise<TableDetail> {
	const [fields, views] = await Promise.all([fieldsOf(db, table.id), viewsOf(db, table.id)]);
	return {
		id: table.id,
		baseId: table.base_id,
		name: table.name,
		sortOrder: Number(table.sort_order),
		fields,
		views,
	};
}

async function tablesOfBase(db: TablesDb, baseId: string): Promise<TableRow[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_tables_tables WHERE base_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT ?")
		.bind(baseId, TABLES_LIMITS.tablesPerBase)
		.all<TableRow>();
	return results ?? [];
}

const summary = (base: BaseRow, role: TablesRole): BaseSummary => ({
	id: base.id,
	name: base.name,
	description: base.description ?? "",
	ownerId: base.owner_id,
	role,
	publicLinkEnabled: Boolean(base.public_token),
	createdAt: Number(base.created_at),
	updatedAt: Number(base.updated_at),
});

/* -------------------------------------------------------------------- bases */

export async function listBases(db: TablesDb, actor: TablesActor): Promise<BaseSummary[]> {
	await ensureTablesTables(db);
	const { results } = await db
		.prepare(
			`SELECT b.*, m.role AS member_role FROM ep_tables_bases b
			 LEFT JOIN ep_tables_members m ON m.base_id = b.id AND m.user_id = ?
			 WHERE b.owner_id = ? OR m.user_id IS NOT NULL
			 ORDER BY b.updated_at DESC LIMIT 200`,
		)
		.bind(actor.id, actor.id)
		.all<BaseRow & { member_role: string | null }>();
	return (results ?? []).map((row) =>
		summary(row, row.owner_id === actor.id ? "owner" : row.member_role === "editor" ? "editor" : "viewer"),
	);
}

export async function createBase(
	db: TablesDb,
	actor: TablesActor,
	input: { name?: unknown; description?: unknown; firstTableName?: unknown; firstFieldName?: unknown },
): Promise<BaseSummary> {
	await ensureTablesTables(db);
	const name = cleanName(input.name, "Base name");
	if (!name.ok) throw new TablesError(name.error);
	const owned = await db
		.prepare("SELECT COUNT(*) AS n FROM ep_tables_bases WHERE owner_id = ?")
		.bind(actor.id)
		.first<{ n: number }>();
	if (Number(owned?.n ?? 0) >= TABLES_LIMITS.basesPerOwner) {
		throw new TablesError(`A user can own at most ${TABLES_LIMITS.basesPerOwner} bases`);
	}
	const now = Date.now();
	const baseId = newId("base");
	const description = typeof input.description === "string" ? input.description.slice(0, 1000) : "";
	await db
		.prepare(
			"INSERT INTO ep_tables_bases (id, owner_id, name, description, public_token, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
		)
		.bind(baseId, actor.id, name.value, description, now, now)
		.run();
	// A base starts usable: one table, one text field, one grid view.
	const tableName = cleanName(input.firstTableName ?? "Table 1", "Table name");
	const fieldName = cleanName(input.firstFieldName ?? "Name", "Field name");
	await insertTable(db, baseId, tableName.ok ? tableName.value : "Table 1", 0, now);
	const tables = await tablesOfBase(db, baseId);
	const table = tables[0];
	await db
		.prepare(
			"INSERT INTO ep_tables_fields (id, table_id, name, type, options_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, 'text', '{}', 0, ?, ?)",
		)
		.bind(newId("fld"), table.id, fieldName.ok ? fieldName.value : "Name", now, now)
		.run();
	await db
		.prepare(
			"INSERT INTO ep_tables_views (id, table_id, name, kind, config_json, sort_order, created_at, updated_at) VALUES (?, ?, 'Grid', 'grid', ?, 0, ?, ?)",
		)
		.bind(newId("view"), table.id, JSON.stringify(emptyViewConfig()), now, now)
		.run();
	const base = await db.prepare("SELECT * FROM ep_tables_bases WHERE id = ? LIMIT 1").bind(baseId).first<BaseRow>();
	return summary(base!, "owner");
}

async function insertTable(db: TablesDb, baseId: string, name: string, sortOrder: number, now: number): Promise<string> {
	const id = newId("tbl");
	await db
		.prepare("INSERT INTO ep_tables_tables (id, base_id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
		.bind(id, baseId, name, sortOrder, now, now)
		.run();
	return id;
}

export async function getBaseDetail(db: TablesDb, actor: TablesActor, baseId: string) {
	const { base, role } = await requireBase(db, actor, baseId, "viewer");
	const tables = await Promise.all((await tablesOfBase(db, baseId)).map((table) => tableDetail(db, table)));
	return {
		base: summary(base, role),
		// The token itself is owner-only; others just learn that a link exists.
		publicToken: role === "owner" ? base.public_token : null,
		tables,
		members: role === "owner" ? await listMembers(db, baseId) : [],
	};
}

export async function updateBase(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	input: { name?: unknown; description?: unknown },
): Promise<BaseSummary> {
	const { base, role } = await requireBase(db, actor, baseId, "editor");
	const name = input.name === undefined ? base.name : cleanName(input.name, "Base name");
	if (typeof name !== "string" && !name.ok) throw new TablesError(name.error);
	const description =
		input.description === undefined
			? base.description
			: typeof input.description === "string"
				? input.description.slice(0, 1000)
				: base.description;
	await db
		.prepare("UPDATE ep_tables_bases SET name = ?, description = ?, updated_at = ? WHERE id = ?")
		.bind(typeof name === "string" ? name : name.value, description, Date.now(), baseId)
		.run();
	const fresh = await db.prepare("SELECT * FROM ep_tables_bases WHERE id = ? LIMIT 1").bind(baseId).first<BaseRow>();
	return summary(fresh!, role);
}

export async function deleteBase(db: TablesDb, actor: TablesActor, baseId: string): Promise<void> {
	await requireBase(db, actor, baseId, "owner");
	const tables = await tablesOfBase(db, baseId);
	for (const table of tables) await deleteTableRows(db, table.id);
	await db.prepare("DELETE FROM ep_tables_members WHERE base_id = ?").bind(baseId).run();
	await db.prepare("DELETE FROM ep_tables_tables WHERE base_id = ?").bind(baseId).run();
	await db.prepare("DELETE FROM ep_tables_bases WHERE id = ?").bind(baseId).run();
}

async function deleteTableRows(db: TablesDb, tableId: string): Promise<void> {
	await db.prepare("DELETE FROM ep_tables_records WHERE table_id = ?").bind(tableId).run();
	await db.prepare("DELETE FROM ep_tables_fields WHERE table_id = ?").bind(tableId).run();
	await db.prepare("DELETE FROM ep_tables_views WHERE table_id = ?").bind(tableId).run();
}

/* ------------------------------------------------------------------ sharing */

async function listMembers(db: TablesDb, baseId: string): Promise<BaseMember[]> {
	const { results } = await db
		.prepare(
			`SELECT m.user_id, m.role, u.email, u.name FROM ep_tables_members m
			 JOIN users u ON u.id = m.user_id WHERE m.base_id = ? ORDER BY u.email ASC LIMIT 200`,
		)
		.bind(baseId)
		.all<{ user_id: string; role: string; email: string; name: string }>();
	return (results ?? []).map((row) => ({
		userId: row.user_id,
		email: row.email,
		name: row.name ?? "",
		role: row.role === "editor" ? "editor" : "viewer",
	}));
}

export async function shareBase(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	input: { email?: unknown; role?: unknown },
): Promise<BaseMember[]> {
	const { base } = await requireBase(db, actor, baseId, "owner");
	const email = typeof input.email === "string" ? input.email.trim() : "";
	if (!email) throw new TablesError("An email address is required");
	const role = input.role === "editor" ? "editor" : input.role === "viewer" ? "viewer" : null;
	if (!role) throw new TablesError('Role must be "viewer" or "editor"');
	const user = await db
		.prepare("SELECT id FROM users WHERE lower(email) = lower(?) AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1")
		.bind(email)
		.first<{ id: string }>();
	if (!user) throw new TablesError("No workspace account with that email", 404);
	if (user.id === base.owner_id) throw new TablesError("The owner already has full access");
	const existing = await db
		.prepare("SELECT user_id FROM ep_tables_members WHERE base_id = ? AND user_id = ? LIMIT 1")
		.bind(baseId, user.id)
		.first<{ user_id: string }>();
	if (existing) {
		await db
			.prepare("UPDATE ep_tables_members SET role = ? WHERE base_id = ? AND user_id = ?")
			.bind(role, baseId, user.id)
			.run();
	} else {
		await db
			.prepare("INSERT INTO ep_tables_members (base_id, user_id, role, created_at) VALUES (?, ?, ?, ?)")
			.bind(baseId, user.id, role, Date.now())
			.run();
	}
	return listMembers(db, baseId);
}

export async function unshareBase(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	userId: string,
): Promise<BaseMember[]> {
	await requireBase(db, actor, baseId, "owner");
	await db.prepare("DELETE FROM ep_tables_members WHERE base_id = ? AND user_id = ?").bind(baseId, userId).run();
	return listMembers(db, baseId);
}

function newPublicToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Owner-only: turn the read-only public link on (fresh token), regenerate it, or off. */
export async function setPublicLink(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	enabled: boolean,
): Promise<{ publicToken: string | null }> {
	await requireBase(db, actor, baseId, "owner");
	const token = enabled ? newPublicToken() : null;
	await db
		.prepare("UPDATE ep_tables_bases SET public_token = ?, updated_at = ? WHERE id = ?")
		.bind(token, Date.now(), baseId)
		.run();
	return { publicToken: token };
}

/**
 * The public read-only view of a base. Attachment ids and person emails never
 * leave through here: attachments keep only their display name, people only
 * their display name, and members/owner are not included at all.
 */
export async function getPublicBase(db: TablesDb, token: string) {
	await ensureTablesTables(db);
	if (!token || token.length < 20) throw new TablesError("Link not found", 404);
	const base = await db
		.prepare("SELECT * FROM ep_tables_bases WHERE public_token = ? LIMIT 1")
		.bind(token)
		.first<BaseRow>();
	if (!base) throw new TablesError("Link not found", 404);
	const tables: unknown[] = [];
	for (const table of await tablesOfBase(db, base.id)) {
		const detail = await tableDetail(db, table);
		const { records, linked, people } = await readRecords(db, detail);
		tables.push({
			...detail,
			records: records.map((record) => ({
				...record,
				createdBy: "",
				values: Object.fromEntries(
					Object.entries(record.values).map(([fieldId, value]) => {
						const field = detail.fields.find((candidate) => candidate.id === fieldId);
						if (field?.type === "attachment" && Array.isArray(value)) {
							return [fieldId, value.map((file) => ({ id: "", name: (file as { name: string }).name }))];
						}
						return [fieldId, value];
					}),
				),
			})),
			linked,
			people,
		});
	}
	return { base: { id: base.id, name: base.name, description: base.description ?? "" }, tables };
}

/* ------------------------------------------------------------------- tables */

export async function createTable(
	db: TablesDb,
	actor: TablesActor,
	baseId: string,
	input: { name?: unknown },
): Promise<TableDetail> {
	await requireBase(db, actor, baseId, "editor");
	const name = cleanName(input.name, "Table name");
	if (!name.ok) throw new TablesError(name.error);
	const existing = await tablesOfBase(db, baseId);
	if (existing.length >= TABLES_LIMITS.tablesPerBase) {
		throw new TablesError(`A base can hold at most ${TABLES_LIMITS.tablesPerBase} tables`);
	}
	if (existing.some((table) => table.name.toLowerCase() === name.value.toLowerCase())) {
		throw new TablesError(`A table named "${name.value}" already exists in this base`);
	}
	const now = Date.now();
	const id = await insertTable(db, baseId, name.value, existing.length, now);
	await db
		.prepare(
			"INSERT INTO ep_tables_fields (id, table_id, name, type, options_json, sort_order, created_at, updated_at) VALUES (?, ?, 'Name', 'text', '{}', 0, ?, ?)",
		)
		.bind(newId("fld"), id, now, now)
		.run();
	await db
		.prepare(
			"INSERT INTO ep_tables_views (id, table_id, name, kind, config_json, sort_order, created_at, updated_at) VALUES (?, ?, 'Grid', 'grid', ?, 0, ?, ?)",
		)
		.bind(newId("view"), id, JSON.stringify(emptyViewConfig()), now, now)
		.run();
	return tableDetail(db, (await tableRow(db, id))!);
}

export async function renameTable(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	input: { name?: unknown },
): Promise<TableDetail> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const name = cleanName(input.name, "Table name");
	if (!name.ok) throw new TablesError(name.error);
	const siblings = await tablesOfBase(db, table.base_id);
	if (siblings.some((other) => other.id !== tableId && other.name.toLowerCase() === name.value.toLowerCase())) {
		throw new TablesError(`A table named "${name.value}" already exists in this base`);
	}
	await db
		.prepare("UPDATE ep_tables_tables SET name = ?, updated_at = ? WHERE id = ?")
		.bind(name.value, Date.now(), tableId)
		.run();
	return tableDetail(db, (await tableRow(db, tableId))!);
}

export async function deleteTable(db: TablesDb, actor: TablesActor, tableId: string): Promise<void> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	// Refuse while another table links here: deleting would strand link fields.
	for (const sibling of await tablesOfBase(db, table.base_id)) {
		if (sibling.id === tableId) continue;
		const fields = await fieldsOf(db, sibling.id);
		const linking = fields.find((field) => field.type === "link" && field.options.linkedTableId === tableId);
		if (linking) {
			throw new TablesError(
				`Table "${sibling.name}" links to this table (field "${linking.name}"); delete that field first`,
				409,
			);
		}
	}
	await deleteTableRows(db, tableId);
	await db.prepare("DELETE FROM ep_tables_tables WHERE id = ?").bind(tableId).run();
}

/* ------------------------------------------------------------------- fields */

export async function addField(db: TablesDb, actor: TablesActor, tableId: string, input: unknown): Promise<TableField> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const fields = await fieldsOf(db, tableId);
	if (fields.length >= TABLES_LIMITS.fieldsPerTable) {
		throw new TablesError(`A table can hold at most ${TABLES_LIMITS.fieldsPerTable} fields`);
	}
	const checked = validateFieldInput(input, {
		siblingNames: fields.map((field) => field.name),
		tableIdsInBase: (await tablesOfBase(db, table.base_id)).map((candidate) => candidate.id),
		selfTableId: tableId,
	});
	if (!checked.ok) throw new TablesError(checked.error);
	const now = Date.now();
	const id = newId("fld");
	await db
		.prepare(
			"INSERT INTO ep_tables_fields (id, table_id, name, type, options_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(id, tableId, checked.value.name, checked.value.type, JSON.stringify(checked.value.options), fields.length, now, now)
		.run();
	return { id, tableId, ...checked.value, sortOrder: fields.length };
}

/**
 * Rename a field or change its options. The type itself is immutable (values
 * would need a migration); delete + recreate is the honest path. Removing a
 * select choice that records still use is refused rather than silently
 * blanking those cells.
 */
export async function updateField(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	fieldId: string,
	input: { name?: unknown; options?: unknown },
): Promise<TableField> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const fields = await fieldsOf(db, tableId);
	const field = fields.find((candidate) => candidate.id === fieldId);
	if (!field) throw new TablesError("Field not found", 404);
	const checked = validateFieldInput(
		{ name: input.name ?? field.name, type: field.type, options: input.options ?? field.options },
		{
			siblingNames: fields.filter((other) => other.id !== fieldId).map((other) => other.name),
			tableIdsInBase: (await tablesOfBase(db, table.base_id)).map((candidate) => candidate.id),
			selfTableId: tableId,
		},
	);
	if (!checked.ok) throw new TablesError(checked.error);
	if (field.type === "select" || field.type === "multi_select") {
		const removed = (field.options.choices ?? []).filter(
			(choice) => !(checked.value.options.choices ?? []).includes(choice),
		);
		if (removed.length) {
			const { records } = await readRecords(db, await tableDetail(db, table));
			const inUse = records.some((record) => {
				const value = record.values[fieldId];
				return Array.isArray(value)
					? value.some((item) => removed.includes(item as string))
					: typeof value === "string" && removed.includes(value);
			});
			if (inUse) throw new TablesError(`Choice "${removed[0]}" is still used by records; clear those cells first`, 409);
		}
	}
	await db
		.prepare("UPDATE ep_tables_fields SET name = ?, options_json = ?, updated_at = ? WHERE id = ? AND table_id = ?")
		.bind(checked.value.name, JSON.stringify(checked.value.options), Date.now(), fieldId, tableId)
		.run();
	return { ...field, name: checked.value.name, options: checked.value.options };
}

export async function deleteField(db: TablesDb, actor: TablesActor, tableId: string, fieldId: string): Promise<void> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const fields = await fieldsOf(db, tableId);
	if (!fields.some((field) => field.id === fieldId)) throw new TablesError("Field not found", 404);
	if (fields.length === 1) throw new TablesError("A table needs at least one field");
	const views = await viewsOf(db, tableId);
	const dependent = views.find(
		(view) => view.config.groupFieldId === fieldId || view.config.dateFieldId === fieldId,
	);
	if (dependent) {
		throw new TablesError(`View "${dependent.name}" is built on this field; delete that view first`, 409);
	}
	// Strip the field from record values and from view filters/sorts/grouping.
	const { records } = await readRecords(db, await tableDetail(db, table));
	const now = Date.now();
	for (const record of records) {
		if (!(fieldId in record.values)) continue;
		const values = { ...record.values };
		delete values[fieldId];
		await db
			.prepare("UPDATE ep_tables_records SET values_json = ?, updated_at = ? WHERE id = ?")
			.bind(JSON.stringify(values), now, record.id)
			.run();
	}
	for (const view of views) {
		const config: TableViewConfig = {
			...view.config,
			filters: view.config.filters.filter((filter) => filter.fieldId !== fieldId),
			sorts: view.config.sorts.filter((sort) => sort.fieldId !== fieldId),
			groupByFieldId: view.config.groupByFieldId === fieldId ? undefined : view.config.groupByFieldId,
			coverFieldId: view.config.coverFieldId === fieldId ? undefined : view.config.coverFieldId,
		};
		await db
			.prepare("UPDATE ep_tables_views SET config_json = ?, updated_at = ? WHERE id = ?")
			.bind(JSON.stringify(config), now, view.id)
			.run();
	}
	await db.prepare("DELETE FROM ep_tables_fields WHERE id = ? AND table_id = ?").bind(fieldId, tableId).run();
}

/* -------------------------------------------------------------------- views */

export async function addView(db: TablesDb, actor: TablesActor, tableId: string, input: unknown): Promise<TableView> {
	await requireTable(db, actor, tableId, "editor");
	const [fields, views] = await Promise.all([fieldsOf(db, tableId), viewsOf(db, tableId)]);
	if (views.length >= TABLES_LIMITS.viewsPerTable) {
		throw new TablesError(`A table can hold at most ${TABLES_LIMITS.viewsPerTable} views`);
	}
	const checked = validateViewInput(input, fields);
	if (!checked.ok) throw new TablesError(checked.error);
	const now = Date.now();
	const id = newId("view");
	await db
		.prepare(
			"INSERT INTO ep_tables_views (id, table_id, name, kind, config_json, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(id, tableId, checked.value.name, checked.value.kind, JSON.stringify(checked.value.config), views.length, now, now)
		.run();
	return { id, tableId, ...checked.value, sortOrder: views.length };
}

export async function updateView(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	viewId: string,
	input: unknown,
): Promise<TableView> {
	await requireTable(db, actor, tableId, "editor");
	const [fields, views] = await Promise.all([fieldsOf(db, tableId), viewsOf(db, tableId)]);
	const view = views.find((candidate) => candidate.id === viewId);
	if (!view) throw new TablesError("View not found", 404);
	const raw = (input ?? {}) as Record<string, unknown>;
	const checked = validateViewInput(
		{ name: raw.name ?? view.name, kind: raw.kind ?? view.kind, config: raw.config ?? view.config },
		fields,
	);
	if (!checked.ok) throw new TablesError(checked.error);
	await db
		.prepare("UPDATE ep_tables_views SET name = ?, kind = ?, config_json = ?, updated_at = ? WHERE id = ? AND table_id = ?")
		.bind(checked.value.name, checked.value.kind, JSON.stringify(checked.value.config), Date.now(), viewId, tableId)
		.run();
	return { ...view, ...checked.value };
}

export async function deleteView(db: TablesDb, actor: TablesActor, tableId: string, viewId: string): Promise<void> {
	await requireTable(db, actor, tableId, "editor");
	const views = await viewsOf(db, tableId);
	if (!views.some((view) => view.id === viewId)) throw new TablesError("View not found", 404);
	if (views.length === 1) throw new TablesError("A table needs at least one view");
	await db.prepare("DELETE FROM ep_tables_views WHERE id = ? AND table_id = ?").bind(viewId, tableId).run();
}

/* ------------------------------------------------------------------ records */

/** Display labels for linked record ids and person ids used by these records. */
async function resolversFor(db: TablesDb, detail: TableDetail, records: TableRecord[]) {
	const linked: Record<string, string> = {};
	const people: Record<string, string> = {};
	for (const field of detail.fields) {
		if (field.type === "link" && field.options.linkedTableId) {
			const ids = new Set<string>();
			for (const record of records) {
				const value = record.values[field.id];
				if (Array.isArray(value)) for (const id of value as string[]) ids.add(id);
			}
			if (!ids.size) continue;
			const linkedTable = await tableRow(db, field.options.linkedTableId);
			if (!linkedTable) continue;
			const linkedFields = await fieldsOf(db, linkedTable.id);
			// Chunked IN lists: D1 binds at most 100 parameters per statement.
			const idList = [...ids];
			for (let i = 0; i < idList.length; i += 50) {
				const chunk = idList.slice(i, i + 50);
				const { results } = await db
					.prepare(
						`SELECT * FROM ep_tables_records WHERE table_id = ? AND id IN (${chunk.map(() => "?").join(",")}) LIMIT 50`,
					)
					.bind(linkedTable.id, ...chunk)
					.all<RecordRow>();
				for (const row of results ?? []) linked[row.id] = recordTitle(linkedFields, toRecord(row));
			}
		}
		if (field.type === "person") {
			const ids = new Set<string>();
			for (const record of records) {
				const value = record.values[field.id];
				if (Array.isArray(value)) for (const id of value as string[]) ids.add(id);
			}
			const idList = [...ids].filter((id) => !(id in people));
			for (let i = 0; i < idList.length; i += 50) {
				const chunk = idList.slice(i, i + 50);
				if (!chunk.length) continue;
				const { results } = await db
					.prepare(`SELECT id, name, email FROM users WHERE id IN (${chunk.map(() => "?").join(",")}) LIMIT 50`)
					.bind(...chunk)
					.all<{ id: string; name: string; email: string }>();
				for (const row of results ?? []) people[row.id] = row.name || row.email;
			}
		}
	}
	return { linked, people };
}

/**
 * Every record of a table, read in recordsPerQuery-sized chunks. There is no
 * total cap: filters/sorts/search run over the whole table in listRecords and
 * only the returned page is sliced, so page 2+ is reachable and CSV export,
 * public links and field maintenance never silently stop at 1,000 rows.
 * (Memory grows with table size; the page size bounds the response, not the scan.)
 */
async function readRecords(db: TablesDb, detail: TableDetail) {
	const records: TableRecord[] = [];
	for (let offset = 0; ; offset += TABLES_LIMITS.recordsPerQuery) {
		const { results } = await db
			.prepare("SELECT * FROM ep_tables_records WHERE table_id = ? ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?")
			.bind(detail.id, TABLES_LIMITS.recordsPerQuery, offset)
			.all<RecordRow>();
		const chunk = (results ?? []).map(toRecord);
		records.push(...chunk);
		if (chunk.length < TABLES_LIMITS.recordsPerQuery) break;
	}
	const { linked, people } = await resolversFor(db, detail, records);
	return { records, linked, people };
}

export async function listRecords(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	query: TableQuery & { viewId?: string; limit?: number; offset?: number } = {},
) {
	const { table, role } = await requireTable(db, actor, tableId, "viewer");
	const detail = await tableDetail(db, table);
	const { records, linked, people } = await readRecords(db, detail);
	let effective: TableQuery = query;
	if (query.viewId) {
		const view = detail.views.find((candidate) => candidate.id === query.viewId);
		if (!view) throw new TablesError("View not found", 404);
		effective = {
			filters: view.config.filters,
			sorts: view.config.sorts,
			groupByFieldId: view.config.groupByFieldId,
			search: query.search,
		};
	}
	const applied = applyTableQuery(detail.fields, records, effective, { linked, people });
	const { records: pageRecords, page } = paginateRecords(applied.records, query.limit, query.offset);
	// Groups describe the returned page, not the whole filtered set.
	const groups = effective.groupByFieldId
		? applyTableQuery(detail.fields, pageRecords, { groupByFieldId: effective.groupByFieldId }, { linked, people }).groups
		: null;
	return { table: detail, role, records: pageRecords, groups, linked, people, page };
}

export async function getRecord(db: TablesDb, actor: TablesActor, tableId: string, recordId: string) {
	const { table } = await requireTable(db, actor, tableId, "viewer");
	const detail = await tableDetail(db, table);
	const row = await db
		.prepare("SELECT * FROM ep_tables_records WHERE id = ? AND table_id = ? LIMIT 1")
		.bind(recordId, tableId)
		.first<RecordRow>();
	if (!row) throw new TablesError("Record not found", 404);
	const record = toRecord(row);
	const { linked, people } = await resolversFor(db, detail, [record]);
	return { record, linked, people };
}

/**
 * Reference checks the pure core cannot do: linked records must exist in the
 * linked table (same base), people must be active accounts, attachments must
 * be Drive files the actor owns or that are shared with them (and Drive must
 * be on to attach new files). Attachment names are re-read from Drive.
 */
async function validateReferences(
	db: TablesDb,
	actor: TablesActor,
	detail: TableDetail,
	values: TableRecordValues,
): Promise<TableRecordValues> {
	const out = { ...values };
	for (const field of detail.fields) {
		const value = out[field.id];
		if (!Array.isArray(value) || value.length === 0) continue;
		if (field.type === "link") {
			const linkedTableId = field.options.linkedTableId;
			for (const id of value as string[]) {
				const found = linkedTableId
					? await db
							.prepare("SELECT id FROM ep_tables_records WHERE id = ? AND table_id = ? LIMIT 1")
							.bind(id, linkedTableId)
							.first<{ id: string }>()
					: null;
				if (!found) throw new TablesError(`"${field.name}" links to a record that does not exist in the linked table`);
			}
		} else if (field.type === "person") {
			for (const id of value as string[]) {
				const found = await db
					.prepare("SELECT id FROM users WHERE id = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1")
					.bind(id)
					.first<{ id: string }>();
				if (!found) throw new TablesError(`"${field.name}" names a person who is not an active workspace account`);
			}
		} else if (field.type === "attachment") {
			if (!(await isWorkspaceModuleEnabled(db, "drive"))) {
				throw new TablesError("OpenDrive is disabled, so Drive files cannot be attached", 403);
			}
			const files: { id: string; name: string }[] = [];
			for (const file of value as { id: string; name: string }[]) {
				const item = await db
					.prepare(
						`SELECT i.id, i.name FROM drive_items i
						 LEFT JOIN drive_shares s ON s.item_id = i.id AND s.user_id = ?
						 WHERE i.id = ? AND i.trashed_at IS NULL AND (i.owner_id = ? OR s.user_id IS NOT NULL)
						 LIMIT 1`,
					)
					.bind(actor.id, file.id, actor.id)
					.first<{ id: string; name: string }>()
					.catch(() => null);
				if (!item) throw new TablesError(`"${field.name}" attaches a Drive file you cannot access`, 403);
				files.push({ id: item.id, name: item.name });
			}
			out[field.id] = files;
		}
	}
	return out;
}

export async function createRecord(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	valuesInput: unknown,
): Promise<TableRecord> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const detail = await tableDetail(db, table);
	const checked = validateRecordValues(detail.fields, valuesInput);
	if (!checked.ok) throw new TablesError(checked.error);
	const values = await validateReferences(db, actor, detail, checked.value);
	const now = Date.now();
	const id = newId("rec");
	await db
		.prepare(
			"INSERT INTO ep_tables_records (id, table_id, values_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
		)
		.bind(id, tableId, JSON.stringify(values), actor.id, now, now)
		.run();
	await emitAutomateModuleEvent(db, {
		triggerType: "tables_event",
		event: "record_created",
		dedupeKey: `tables:record_created:${id}`,
		payload: { event: "record_created", tableId, recordId: id, valuesJson: JSON.stringify(values).slice(0, 4_000) },
		artifactKind: "tables_record",
		artifactRefId: id,
	});
	return { id, tableId, values, createdBy: actor.id, createdAt: now, updatedAt: now };
}

export async function updateRecord(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	recordId: string,
	valuesInput: unknown,
): Promise<TableRecord> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const detail = await tableDetail(db, table);
	const row = await db
		.prepare("SELECT * FROM ep_tables_records WHERE id = ? AND table_id = ? LIMIT 1")
		.bind(recordId, tableId)
		.first<RecordRow>();
	if (!row) throw new TablesError("Record not found", 404);
	const checked = validateRecordValues(detail.fields, valuesInput, { partial: true });
	if (!checked.ok) throw new TablesError(checked.error);
	// Only the changed fields are reference-checked: an editor must be able to
	// edit a record whose attachment belongs to the owner, without gaining
	// access to that file. Unchanged cells keep their stored references.
	const changed = await validateReferences(db, actor, detail, checked.value);
	const merged = { ...toRecord(row).values, ...changed };
	const now = Date.now();
	await db
		.prepare("UPDATE ep_tables_records SET values_json = ?, updated_at = ? WHERE id = ? AND table_id = ?")
		.bind(JSON.stringify(merged), now, recordId, tableId)
		.run();
	await emitAutomateModuleEvent(db, {
		triggerType: "tables_event",
		event: "record_updated",
		dedupeKey: `tables:record_updated:${recordId}:${now}`,
		payload: { event: "record_updated", tableId, recordId, valuesJson: JSON.stringify(merged).slice(0, 4_000) },
		artifactKind: "tables_record",
		artifactRefId: recordId,
	});
	return { ...toRecord(row), values: merged, updatedAt: now };
}

export async function deleteRecord(
	db: TablesDb,
	actor: TablesActor,
	tableId: string,
	recordId: string,
): Promise<void> {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const row = await db
		.prepare("SELECT id FROM ep_tables_records WHERE id = ? AND table_id = ? LIMIT 1")
		.bind(recordId, tableId)
		.first<{ id: string }>();
	if (!row) throw new TablesError("Record not found", 404);
	await db.prepare("DELETE FROM ep_tables_records WHERE id = ? AND table_id = ?").bind(recordId, tableId).run();

	// Clean up stale link references in other tables of the same base so deleted record IDs never linger.
	const { results: linkFields } = await db
		.prepare(
			`SELECT f.id, f.table_id, f.options_json
			 FROM ep_tables_fields f
			 JOIN ep_tables_tables t ON t.id = f.table_id
			 WHERE t.base_id = ? AND f.type = 'link'`,
		)
		.bind(table.base_id)
		.all<{ id: string; table_id: string; options_json: string }>();

	for (const lf of linkFields ?? []) {
		let targetTableId = "";
		try {
			const cfg = JSON.parse(lf.options_json || "{}") as { linkedTableId?: string };
			targetTableId = cfg.linkedTableId ?? "";
		} catch {
			continue;
		}
		if (targetTableId !== tableId) continue;
		const { results: candidateRows } = await db
			.prepare("SELECT id, values_json FROM ep_tables_records WHERE table_id = ? AND values_json LIKE ?")
			.bind(lf.table_id, `%${recordId}%`)
			.all<{ id: string; values_json: string }>()
			.catch(() => ({ results: [] as { id: string; values_json: string }[] }));
		const now = Date.now();
		for (const candidate of candidateRows ?? []) {
			try {
				const values = JSON.parse(candidate.values_json || "{}") as Record<string, unknown>;
				const cell = values[lf.id];
				if (Array.isArray(cell) && cell.includes(recordId)) {
					values[lf.id] = cell.filter((id) => id !== recordId);
					await db
						.prepare("UPDATE ep_tables_records SET values_json = ?, updated_at = ? WHERE id = ?")
						.bind(JSON.stringify(values), now, candidate.id)
						.run();
				}
			} catch {
				// skip malformed row
			}
		}
	}
}

/* ---------------------------------------------------------------------- CSV */

export async function exportTableCsv(db: TablesDb, actor: TablesActor, tableId: string) {
	const { table } = await requireTable(db, actor, tableId, "viewer");
	const detail = await tableDetail(db, table);
	const { records, linked, people } = await readRecords(db, detail);
	return { filename: `${detail.name.replace(/[^\p{L}\p{N}_-]+/gu, "-") || "table"}.csv`, csv: recordsToCsv(detail.fields, records, { linked, people }) };
}

export async function importTableCsv(db: TablesDb, actor: TablesActor, tableId: string, text: string) {
	const { table } = await requireTable(db, actor, tableId, "editor");
	const detail = await tableDetail(db, table);
	const parsed = csvToRecordValues(detail.fields, text);
	if (!parsed.ok) throw new TablesError(parsed.error);
	let imported = 0;
	const errors = [...parsed.value.errors];
	for (const [index, values] of parsed.value.records.entries()) {
		try {
			const checked = await validateReferences(db, actor, detail, values);
			const now = Date.now();
			await db
				.prepare(
					"INSERT INTO ep_tables_records (id, table_id, values_json, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
				)
				.bind(newId("rec"), tableId, JSON.stringify(checked), actor.id, now, now)
				.run();
			imported++;
		} catch (error) {
			errors.push({ row: index + 2, error: error instanceof Error ? error.message : "Import failed" });
		}
	}
	return { imported, errors, ignoredColumns: parsed.value.ignoredColumns };
}

/* ------------------------------------------------------------- Drive picker */

/** Drive files the actor may attach (own + shared with them), for the picker. */
export async function listAttachableDriveFiles(db: TablesDb, actor: TablesActor, query = "") {
	await ensureTablesTables(db);
	if (!(await isWorkspaceModuleEnabled(db, "drive"))) {
		throw new TablesError("OpenDrive is disabled", 403);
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

export { canEditBase, canManageBase };
