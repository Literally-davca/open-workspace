import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-tables-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/tables/core.ts"),
		i18n: join(root, "src/lib/tables/i18n.ts"),
		service: join(root, "src/lib/tables/service.ts"),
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

const field = (id, name, type, options = {}, sortOrder = 0) => ({ id, tableId: "t1", name, type, options, sortOrder });
const FIELDS = [
	field("f_name", "Name", "text", {}, 0),
	field("f_amount", "Amount", "number", {}, 1),
	field("f_due", "Due", "date", {}, 2),
	field("f_done", "Done", "checkbox", {}, 3),
	field("f_status", "Status", "select", { choices: ["Todo", "Doing", "Done"] }, 4),
	field("f_tags", "Tags", "multi_select", { choices: ["a", "b"] }, 5),
	field("f_link", "Linked", "link", { linkedTableId: "t2" }, 6),
	field("f_files", "Files", "attachment", {}, 7),
	field("f_who", "Who", "person", {}, 8),
];
const record = (id, values, createdAt = 1) => ({
	id, tableId: "t1", values, createdBy: "u1", createdAt, updatedAt: createdAt,
});

test("field input validation fails closed", () => {
	assert.equal(core.validateFieldInput({ name: "X", type: "nope" }).ok, false);
	assert.equal(core.validateFieldInput({ name: " ", type: "text" }).ok, false);
	assert.equal(core.validateFieldInput({ name: "Name", type: "text" }, { siblingNames: ["name"] }).ok, false);
	assert.equal(core.validateFieldInput({ name: "S", type: "select", options: { choices: [] } }).ok, false);
	assert.deepEqual(
		core.validateFieldInput({ name: "S", type: "select", options: { choices: [" A ", "A", "B"] } }).value.options.choices,
		["A", "B"],
	);
	assert.equal(core.validateFieldInput({ name: "L", type: "link", options: {} }).ok, false);
	assert.equal(
		core.validateFieldInput({ name: "L", type: "link", options: { linkedTableId: "other" } }, { tableIdsInBase: ["t1"] }).ok,
		false,
	);
	assert.equal(
		core.validateFieldInput({ name: "L", type: "link", options: { linkedTableId: "t1" } }, { tableIdsInBase: ["t1"] }).ok,
		true,
	);
});

test("record values are typed, unknown fields refused, partial keeps only given", () => {
	const ok = core.validateRecordValues(FIELDS, {
		f_name: "Alpha", f_amount: "42", f_due: "2026-12-20", f_done: true,
		f_status: "Doing", f_tags: ["a", "a"], f_link: ["r9"], f_who: ["u2"],
	});
	assert.equal(ok.ok, true);
	assert.equal(ok.value.f_amount, 42);
	assert.deepEqual(ok.value.f_tags, ["a"]);
	assert.equal(ok.value.f_files, null);
	for (const bad of [
		{ nope: 1 },
		{ f_amount: "abc" },
		{ f_due: "2026-02-30" },
		{ f_due: "20.12.2026" },
		{ f_done: "yes" },
		{ f_status: "Nope" },
		{ f_tags: ["c"] },
		{ f_name: 5 },
	]) {
		assert.equal(core.validateRecordValues(FIELDS, bad).ok, false, JSON.stringify(bad));
	}
	const partial = core.validateRecordValues(FIELDS, { f_name: "B" }, { partial: true });
	assert.deepEqual(partial.value, { f_name: "B" });
});

test("view input checks kind-specific fields and filter/sort references", () => {
	assert.equal(core.validateViewInput({ name: "K", kind: "kanban", config: {} }, FIELDS).ok, false);
	assert.equal(core.validateViewInput({ name: "K", kind: "kanban", config: { groupFieldId: "f_name" } }, FIELDS).ok, false);
	assert.equal(core.validateViewInput({ name: "K", kind: "kanban", config: { groupFieldId: "f_status" } }, FIELDS).ok, true);
	assert.equal(core.validateViewInput({ name: "C", kind: "calendar", config: { dateFieldId: "f_due" } }, FIELDS).ok, true);
	assert.equal(core.validateViewInput({ name: "G", kind: "gallery", config: { coverFieldId: "f_name" } }, FIELDS).ok, false);
	assert.equal(
		core.validateViewInput({ name: "G", kind: "grid", config: { filters: [{ fieldId: "nope", op: "eq", value: 1 }] } }, FIELDS).ok,
		false,
	);
	assert.equal(
		core.validateViewInput({ name: "G", kind: "grid", config: { filters: [{ fieldId: "f_name", op: "hack", value: 1 }] } }, FIELDS).ok,
		false,
	);
});

test("applyTableQuery filters, sorts (empties last) and groups in choice order", () => {
	const records = [
		record("r1", { f_name: "Alpha", f_amount: 5, f_status: "Done" }, 1),
		record("r2", { f_name: "beta", f_amount: null, f_status: "Todo" }, 2),
		record("r3", { f_name: "Gamma", f_amount: 9, f_status: "Todo" }, 3),
		record("r4", { f_name: "delta", f_amount: 1, f_status: null }, 4),
	];
	const filtered = core.applyTableQuery(FIELDS, records, {
		filters: [{ fieldId: "f_amount", op: "gte", value: 5 }],
	});
	assert.deepEqual(filtered.records.map((r) => r.id), ["r1", "r3"]);
	const sorted = core.applyTableQuery(FIELDS, records, {
		sorts: [{ fieldId: "f_amount", direction: "desc" }],
	});
	assert.deepEqual(sorted.records.map((r) => r.id), ["r3", "r1", "r4", "r2"]);
	const grouped = core.applyTableQuery(FIELDS, records, { groupByFieldId: "f_status" });
	assert.deepEqual(grouped.groups.map((g) => g.label), ["Todo", "Done", ""]);
	const searched = core.applyTableQuery(FIELDS, records, { search: "ALPH" });
	assert.deepEqual(searched.records.map((r) => r.id), ["r1"]);
});

test("CSV export/import round-trips typed values and reports bad rows", () => {
	const records = [
		record("r1", {
			f_name: 'A, "quoted"', f_amount: 3.5, f_due: "2026-01-02", f_done: true,
			f_status: "Doing", f_tags: ["a", "b"], f_link: ["r9"], f_who: ["u2"],
			f_files: [{ id: "d1", name: "file.pdf" }],
		}),
	];
	const csv = core.recordsToCsv(FIELDS, records);
	assert.match(csv, /"A, ""quoted"""/);
	const parsed = core.csvToRecordValues(FIELDS, csv);
	assert.equal(parsed.ok, true);
	assert.equal(parsed.value.records.length, 1);
	assert.equal(parsed.value.records[0].f_name, 'A, "quoted"');
	assert.equal(parsed.value.records[0].f_amount, 3.5);
	assert.deepEqual(parsed.value.records[0].f_tags, ["a", "b"]);
	assert.deepEqual(parsed.value.records[0].f_link, ["r9"]);
	assert.ok(parsed.value.ignoredColumns.includes("Files"));
	const semicolon = core.csvToRecordValues(FIELDS, "Name;Amount\nX;1,5\nY;abc\n");
	assert.equal(semicolon.value.records.length, 1);
	assert.equal(semicolon.value.records[0].f_amount, 1.5);
	assert.equal(semicolon.value.errors.length, 1);
	assert.equal(core.csvToRecordValues(FIELDS, "Nope\n1\n").ok, false);
});

test("i18n has the same keys in EN and CS", () => {
	assert.deepEqual(Object.keys(i18n.TABLES_STRINGS.cs).sort(), Object.keys(i18n.TABLES_STRINGS.en).sort());
	assert.equal(i18n.tablesText("cs", "tables.addRecord"), "Přidat záznam");
	assert.equal(i18n.tablesText("en", "tables.recordsCount", { count: 3 }), "3 record(s)");
});

/* --------------------------------------------------------- service on SQLite */

function makeDb() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, disabled INTEGER DEFAULT 0, deleted_at INTEGER);
		CREATE TABLE drive_items (id TEXT PRIMARY KEY, owner_id TEXT, parent_id TEXT, kind TEXT, name TEXT, content_type TEXT, trashed_at INTEGER);
		CREATE TABLE drive_shares (id TEXT PRIMARY KEY, item_id TEXT, user_id TEXT, role TEXT);
		INSERT INTO users VALUES ('u1','owner@example.com','Owner',0,NULL),('u2','editor@example.com','Editor',0,NULL),('u3','viewer@example.com','Viewer',0,NULL),('u4','stranger@example.com','Stranger',0,NULL);
		INSERT INTO drive_items VALUES ('d1','u1',NULL,'file','spec.pdf','application/pdf',NULL),('d2','u4',NULL,'file','secret.pdf','application/pdf',NULL);
	`);
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => sqlite.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
		run: async () => sqlite.prepare(sql).run(...args),
	});
	return { prepare: (sql) => wrap(sql) };
}

const owner = { id: "u1", email: "owner@example.com", name: "Owner" };
const editor = { id: "u2", email: "editor@example.com", name: "Editor" };
const viewer = { id: "u3", email: "viewer@example.com", name: "Viewer" };
const stranger = { id: "u4", email: "stranger@example.com", name: "Stranger" };

test("service: base lifecycle, sharing roles, records, links, attachments, public link", async () => {
	const db = makeDb();
	const base = await service.createBase(db, owner, { name: "Projects" });
	assert.equal(base.role, "owner");
	let detail = await service.getBaseDetail(db, owner, base.id);
	assert.equal(detail.tables.length, 1);
	const tasks = detail.tables[0];
	const nameField = tasks.fields[0];

	// A stranger sees 404, exactly like a missing base.
	await assert.rejects(() => service.getBaseDetail(db, stranger, base.id), /Base not found/);

	// Second table + link field + typed fields.
	const people = await service.createTable(db, owner, base.id, { name: "People" });
	const status = await service.addField(db, owner, tasks.id, {
		name: "Status", type: "select", options: { choices: ["Todo", "Done"] },
	});
	const assignee = await service.addField(db, owner, tasks.id, {
		name: "Assignee", type: "link", options: { linkedTableId: people.id },
	});
	const who = await service.addField(db, owner, tasks.id, { name: "Who", type: "person" });
	const files = await service.addField(db, owner, tasks.id, { name: "Files", type: "attachment" });
	const personRecord = await service.createRecord(db, owner, people.id, {
		[people.fields[0].id]: "Ada",
	});
	const task = await service.createRecord(db, owner, tasks.id, {
		[nameField.id]: "Ship it",
		[status.id]: "Todo",
		[assignee.id]: [personRecord.id],
		[who.id]: ["u2"],
		[files.id]: [{ id: "d1", name: "forged-name.pdf" }],
	});
	// Attachment name is re-read from Drive, not trusted from the client.
	assert.deepEqual(task.values[files.id], [{ id: "d1", name: "spec.pdf" }]);

	// Bad references fail closed.
	await assert.rejects(
		() => service.createRecord(db, owner, tasks.id, { [assignee.id]: ["rec_nope"] }),
		/does not exist/,
	);
	await assert.rejects(
		() => service.createRecord(db, owner, tasks.id, { [files.id]: [{ id: "d2", name: "x" }] }),
		/cannot access/,
	);
	await assert.rejects(
		() => service.createRecord(db, owner, tasks.id, { [who.id]: ["u_nope"] }),
		/not an active/,
	);

	// Sharing: viewer reads but cannot write; editor writes but cannot share.
	await service.shareBase(db, owner, base.id, { email: "viewer@example.com", role: "viewer" });
	await service.shareBase(db, owner, base.id, { email: "editor@example.com", role: "editor" });
	const listed = await service.listRecords(db, viewer, tasks.id, {});
	assert.equal(listed.records.length, 1);
	assert.equal(listed.linked[personRecord.id], "Ada");
	assert.equal(listed.people.u2, "Editor");
	await assert.rejects(
		() => service.createRecord(db, viewer, tasks.id, { [nameField.id]: "Nope" }),
		/permission/,
	);
	await assert.rejects(
		() => service.shareBase(db, editor, base.id, { email: "stranger@example.com", role: "viewer" }),
		/permission/,
	);
	const edited = await service.updateRecord(db, editor, tasks.id, task.id, { [status.id]: "Done" });
	assert.equal(edited.values[status.id], "Done");
	assert.equal(edited.values[nameField.id], "Ship it");

	// View with filter + kanban validation through the service.
	const view = await service.addView(db, editor, tasks.id, {
		name: "Board", kind: "kanban", config: { groupFieldId: status.id, filters: [], sorts: [] },
	});
	assert.equal(view.kind, "kanban");
	// Deleting the kanban group field is refused; deleting a used choice too.
	await assert.rejects(() => service.deleteField(db, owner, tasks.id, status.id), /built on this field/);
	await assert.rejects(
		() => service.updateField(db, owner, tasks.id, status.id, { options: { choices: ["Todo"] } }),
		/still used/,
	);
	// Deleting a linked-to table is refused.
	await assert.rejects(() => service.deleteTable(db, owner, people.id), /links to this table/);

	// CSV export/import through the service.
	const exported = await service.exportTableCsv(db, viewer, tasks.id);
	assert.match(exported.csv, /Ship it/);
	const imported = await service.importTableCsv(db, editor, tasks.id, "Name,Status\nImported,Todo\nBad,Nope\n");
	assert.equal(imported.imported, 1);
	assert.equal(imported.errors.length, 1);

	// Public link: read-only, attachment ids stripped, off = 404.
	const { publicToken } = await service.setPublicLink(db, owner, base.id, true);
	assert.ok(publicToken.length >= 32);
	const publicBase = await service.getPublicBase(db, publicToken);
	const publicTask = publicBase.tables.find((t) => t.id === tasks.id).records[0];
	assert.deepEqual(publicTask.values[files.id], [{ id: "", name: "spec.pdf" }]);
	assert.equal(publicTask.createdBy, "");
	await service.setPublicLink(db, owner, base.id, false);
	await assert.rejects(() => service.getPublicBase(db, publicToken), /Link not found/);

	// Unshare + delete base cascades.
	await service.unshareBase(db, owner, base.id, "u3");
	await assert.rejects(() => service.getBaseDetail(db, viewer, base.id), /Base not found/);
	await service.deleteBase(db, owner, base.id);
	assert.deepEqual(await service.listBases(db, owner), []);
	detail = null;
});

/* ------------------------------------------------------------ static wiring */

test("module is registered default-off with app tile, scopes, migrations and backups", () => {
	const modules = readFileSync(join(root, "src/lib/workspace/modules.ts"), "utf8");
	assert.match(modules, /\| "tables"/);
	assert.match(modules, /id: "tables", name: "OpenTables"[^}]*defaultEnabled: false, appId: "app-tables"/);
	const availability = readFileSync(join(root, "src/lib/apps/availability-utils.ts"), "utf8");
	assert.match(availability, /app-tables.*\/tables.*apps\.tables/);
	const scopes = readFileSync(join(root, "src/lib/api/scopes.ts"), "utf8");
	assert.match(scopes, /"tables:read", "tables:write"/);
	const floating = readFileSync(join(root, "src/components/agent/floating-assistant.tsx"), "utf8");
	assert.match(floating, /"\/tables"/);
	const registry = readFileSync(join(root, "src/lib/tools/registry.ts"), "utf8");
	assert.match(registry, /tablesTools\(env\)/);
	for (const [dirName, tag] of [
		["drizzle/migrations", "0143_ep_tables.sql"],
		["drizzle/migrations-pg", "0067_ep_tables.sql"],
		["drizzle/migrations-mysql", "0067_ep_tables.sql"],
	]) {
		const path = join(root, dirName, tag);
		assert.ok(existsSync(path), path);
		const sql = readFileSync(path, "utf8");
		for (const table of ["ep_tables_bases", "ep_tables_members", "ep_tables_tables", "ep_tables_fields", "ep_tables_views", "ep_tables_records"]) {
			assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${tag} ${table}`);
		}
		const journal = JSON.parse(readFileSync(join(root, dirName, "meta/_journal.json"), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === tag.replace(".sql", "")), `${tag} journal`);
	}
	assert.match(readFileSync(join(root, "drizzle/migrations-mysql/0067_ep_tables.sql"), "utf8"), /LONGTEXT/);
	for (const file of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const content = readFileSync(join(root, file), "utf8");
		for (const table of ["ep_tables_bases", "ep_tables_records"]) {
			assert.ok(content.includes(`"${table}"`), `${file} ${table}`);
		}
	}
	// Fail-closed gate on every surface.
	const http = readFileSync(join(root, "src/lib/tables/http.ts"), "utf8");
	assert.match(http, /isWorkspaceModuleEnabled\(env\.DB, "tables"\)/);
	assert.match(http, /status: 404/);
});

test("pagination: pages beyond the first, page metadata, clamping", async () => {
	assert.deepEqual(core.normalizeRecordsPage(5000, -3), { limit: 1000, offset: 0 });
	assert.deepEqual(core.normalizeRecordsPage(undefined, undefined), { limit: 1000, offset: 0 });
	const db = makeDb();
	const base = await service.createBase(db, owner, { name: "Paged" });
	const detail = await service.getBaseDetail(db, owner, base.id);
	const table = detail.tables[0];
	const nameField = table.fields[0];
	for (let i = 0; i < 7; i++) {
		await service.createRecord(db, owner, table.id, { [nameField.id]: `Row ${i}` });
	}
	const first = await service.listRecords(db, owner, table.id, { limit: 3, offset: 0 });
	assert.equal(first.records.length, 3);
	assert.deepEqual(first.page, { limit: 3, offset: 0, total: 7, hasMore: true });
	const last = await service.listRecords(db, owner, table.id, { limit: 3, offset: 6 });
	assert.equal(last.records.length, 1);
	assert.equal(last.page.hasMore, false);
	assert.equal(last.page.total, 7);
	// Search applies before paging: total is the filtered count.
	const searched = await service.listRecords(db, owner, table.id, { search: "Row 5", limit: 3 });
	assert.equal(searched.page.total, 1);
	assert.equal(searched.records[0].values[nameField.id], "Row 5");
	// CSV export is not capped at one page.
	const exported = await service.exportTableCsv(db, owner, table.id);
	assert.equal(exported.csv.trim().split("\n").length, 8);
});

test("deleting a record cleans stale link references in the same base", async () => {
	const db = makeDb();
	const base = await service.createBase(db, owner, { name: "Links" });
	let detail = await service.getBaseDetail(db, owner, base.id);
	const tasks = detail.tables[0];
	const people = await service.createTable(db, owner, base.id, { name: "People" });
	detail = await service.getBaseDetail(db, owner, base.id);
	const peopleDetail = detail.tables.find((t) => t.id === people.id);
	const assignee = await service.addField(db, owner, tasks.id, {
		name: "Assignee", type: "link", options: { linkedTableId: people.id },
	});
	const ada = await service.createRecord(db, owner, people.id, { [peopleDetail.fields[0].id]: "Ada" });
	const grace = await service.createRecord(db, owner, people.id, { [peopleDetail.fields[0].id]: "Grace" });
	const task = await service.createRecord(db, owner, tasks.id, {
		[tasks.fields[0].id]: "Ship it", [assignee.id]: [ada.id, grace.id],
	});
	await service.deleteRecord(db, owner, people.id, ada.id);
	const after = await service.listRecords(db, owner, tasks.id, {});
	const row = after.records.find((record) => record.id === task.id);
	assert.deepEqual(row.values[assignee.id], [grace.id], "deleted id must not linger in link cells");
});

test("gallery thumbnails and split controls are wired", () => {
	const controls = readFileSync(join(root, "src/components/tables/table-controls.tsx"), "utf8");
	assert.match(controls, /export function GalleryCover/);
	assert.match(controls, /createObjectURL/);
	const page = readFileSync(join(root, "src/app/tables/[baseId]/page.tsx"), "utf8");
	assert.match(page, /GalleryCover file=\{cover\}/);
	assert.match(page, /loadMoreRecords/);
	assert.ok(page.split("\n").length < 1100, "base page stays split down from the 1,354-line monolith");
});
