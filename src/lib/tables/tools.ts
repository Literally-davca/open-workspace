/*
 * OpenTables assistant tools, offered through the shared tool registry next
 * to the other workspace modules: create a table (in a new or existing base),
 * add a record, and query records. They only exist while the module is on,
 * every call re-checks the module, and rows are scoped to bases the signed-in
 * user can access — the same service functions the UI routes call.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { ToolRunContext } from "@/lib/tools/types";
import { TABLE_FIELD_TYPES, displayValue } from "./core";
import {
	addField,
	createBase,
	createRecord,
	createTable,
	deleteField,
	getBaseDetail,
	listBases,
	listRecords,
	TablesError,
	updateField,
	type TablesActor,
} from "./service";

const READ = "mcp:workspace-read";
const WRITE = "mcp:workspace-write";
const id = z.string().min(1).max(160);

const fieldInput = z.object({
	name: z.string().trim().min(1).max(200),
	type: z.enum(TABLE_FIELD_TYPES).default("text"),
	choices: z.array(z.string().trim().min(1).max(100)).max(100).optional()
		.describe("Choices for select/multi_select fields."),
	linkedTableId: id.optional().describe("For link fields: a table id in the same base."),
});

const actorOf = (context: ToolRunContext): TablesActor => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
});

async function requireTables(context: ToolRunContext) {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, "tables"))) {
		throw new Error("The tables module is disabled");
	}
	return context.env.DB;
}

const tablesToolEntries: ToolEntry[] = [
	{
		name: "tables_list_bases",
		description: "List the user's OpenTables bases (relational tables) with their tables, fields and views. Use this to find base/table/field ids before creating or querying records.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireTables(context);
			const actor = actorOf(context);
			const bases = await listBases(db, actor);
			const detailed: unknown[] = [];
			for (const base of bases.slice(0, 20)) {
				const detail = await getBaseDetail(db, actor, base.id);
				detailed.push({
					id: base.id,
					name: base.name,
					role: base.role,
					tables: detail.tables.map((table) => ({
						id: table.id,
						name: table.name,
						fields: table.fields.map((field) => ({
							id: field.id,
							name: field.name,
							type: field.type,
							...(field.options.choices ? { choices: field.options.choices } : {}),
							...(field.options.linkedTableId ? { linkedTableId: field.options.linkedTableId } : {}),
						})),
						views: table.views.map((view) => ({ id: view.id, name: view.name, kind: view.kind })),
					})),
				});
			}
			return { bases: detailed };
		},
	},
	{
		name: "tables_create_table",
		description: "Create an OpenTables table with typed fields. Give baseId to add it to an existing base (editor access needed), or baseName to create a new base holding it. Field types: text, number, date (YYYY-MM-DD), checkbox, select, multi_select, link (needs linkedTableId), attachment, person.",
		inputSchema: z.object({
			baseId: id.optional(),
			baseName: z.string().trim().min(1).max(200).optional(),
			tableName: z.string().trim().min(1).max(200),
			fields: z.array(fieldInput).min(1).max(50),
		}),
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: {
			baseId?: string;
			baseName?: string;
			tableName: string;
			fields: { name: string; type: string; choices?: string[]; linkedTableId?: string }[];
		}) => {
			const db = await requireTables(context);
			const actor = actorOf(context);
			let baseId = input.baseId;
			let table;
			if (!baseId) {
				const base = await createBase(db, actor, {
					name: input.baseName ?? input.tableName,
					firstTableName: input.tableName,
					firstFieldName: input.fields[0].name,
				});
				baseId = base.id;
				const detail = await getBaseDetail(db, actor, baseId);
				table = detail.tables[0];
				// The seeded first field has the first field's name but type text;
				// if the caller wanted another type, replace it.
				if (input.fields[0].type !== "text") {
					const seeded = table.fields[0];
					const created = await addField(db, actor, table.id, {
						name: `${input.fields[0].name} (tmp)`,
						type: input.fields[0].type,
						options: { choices: input.fields[0].choices, linkedTableId: input.fields[0].linkedTableId },
					});
					await deleteField(db, actor, table.id, seeded.id).catch(() => undefined);
					await updateField(db, actor, table.id, created.id, { name: input.fields[0].name }).catch(() => undefined);
				}
				for (const field of input.fields.slice(1)) {
					await addField(db, actor, table.id, {
						name: field.name,
						type: field.type,
						options: { choices: field.choices, linkedTableId: field.linkedTableId },
					});
				}
			} else {
				table = await createTable(db, actor, baseId, { name: input.tableName });
				// createTable seeds a "Name" text field; rename/replace per input.
				const seeded = table.fields[0];
				if (input.fields[0].type === "text") {
					await updateField(db, actor, table.id, seeded.id, { name: input.fields[0].name });
				} else {
					const created = await addField(db, actor, table.id, {
						name: `${input.fields[0].name} (tmp)`,
						type: input.fields[0].type,
						options: { choices: input.fields[0].choices, linkedTableId: input.fields[0].linkedTableId },
					});
					await deleteField(db, actor, table.id, seeded.id).catch(() => undefined);
					await updateField(db, actor, table.id, created.id, { name: input.fields[0].name }).catch(() => undefined);
				}
				for (const field of input.fields.slice(1)) {
					await addField(db, actor, table.id, {
						name: field.name,
						type: field.type,
						options: { choices: field.choices, linkedTableId: field.linkedTableId },
					});
				}
			}
			const detail = await getBaseDetail(db, actor, baseId);
			const fresh = detail.tables.find((candidate) => candidate.id === table.id) ?? table;
			return {
				baseId,
				table: {
					id: fresh.id,
					name: fresh.name,
					fields: fresh.fields.map((field) => ({ id: field.id, name: field.name, type: field.type })),
				},
				url: `/tables/${baseId}`,
			};
		},
	},
	{
		name: "tables_add_record",
		description: "Add a record to an OpenTables table. values is keyed by field id (see tables_list_bases) or by exact field name. Dates are YYYY-MM-DD, select values are choice labels, link/person values are lists of ids.",
		inputSchema: z.object({
			tableId: id,
			values: z.record(z.string(), z.unknown()),
		}),
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { tableId: string; values: Record<string, unknown> }) => {
			const db = await requireTables(context);
			const actor = actorOf(context);
			const { records: _ignored, table } = await listRecords(db, actor, input.tableId, { limit: 1 });
			const byName = new Map(table.fields.map((field) => [field.name.toLowerCase(), field.id]));
			const values: Record<string, unknown> = {};
			for (const [key, value] of Object.entries(input.values)) {
				values[table.fields.some((field) => field.id === key) ? key : (byName.get(key.toLowerCase()) ?? key)] = value;
			}
			const record = await createRecord(db, actor, input.tableId, values);
			return { record: { id: record.id, tableId: record.tableId, values: record.values } };
		},
	},
	{
		name: "tables_query_records",
		description: "Query records of an OpenTables table, optionally through a saved view (its filters/sorts/grouping) and/or a free-text search. Returns display values per field name plus the raw values.",
		inputSchema: z.object({
			tableId: id,
			viewId: id.optional(),
			search: z.string().trim().max(200).optional(),
			limit: z.number().int().min(1).max(200).default(50),
		}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { tableId: string; viewId?: string; search?: string; limit?: number }) => {
			const db = await requireTables(context);
			const actor = actorOf(context);
			try {
				const result = await listRecords(db, actor, input.tableId, {
					viewId: input.viewId,
					search: input.search,
				});
				const records = result.records.slice(0, input.limit ?? 50).map((record) => ({
					id: record.id,
					values: record.values,
					display: Object.fromEntries(
						result.table.fields.map((field) => [
							field.name,
							displayValue(field, record.values[field.id], { linked: result.linked, people: result.people }),
						]),
					),
				}));
				return {
					table: { id: result.table.id, name: result.table.name },
					count: result.records.length,
					records,
					...(result.groups
						? { groups: result.groups.map((group) => ({ label: group.label, count: group.records.length })) }
						: {}),
				};
			} catch (error) {
				if (error instanceof TablesError) throw new Error(error.message);
				throw error;
			}
		},
	},
];

/** OpenTables tools for the shared registry; empty while the module is off. */
export async function tablesTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "tables"))) return [];
	return tablesToolEntries;
}
