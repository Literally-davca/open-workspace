import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-crm-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		core: join(root, "src/lib/crm/core.ts"),
		i18n: join(root, "src/lib/crm/i18n.ts"),
		service: join(root, "src/lib/crm/service.ts"),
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

test("input validation fails closed", () => {
	const fields = core.ENTITY_FIELDS.companies;
	assert.equal(core.validateInput(fields, { name: "  " }).ok, false);
	assert.equal(core.validateInput(fields, {}).ok, false);
	assert.equal(core.validateInput(fields, { name: "Acme", nope: 1 }).ok, false);
	assert.equal(core.validateInput(fields, { name: "Acme", email: "not-an-email" }).ok, false);
	assert.equal(core.validateInput(fields, { name: "Acme", website: "javascript:alert(1)" }).ok, false);
	const ok = core.validateInput(fields, { name: " Acme ", tags: "VIP, vip, Klient" });
	assert.equal(ok.ok, true);
	assert.equal(ok.value.name, "Acme");
	assert.deepEqual(ok.value.tags, ["vip", "klient"]);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", stage: "closing" }).ok, false);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", probability: 101 }).ok, false);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", valueMinor: -5 }).ok, false);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", expectedCloseDate: "2026-02-30" }).ok, false);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", currency: "koruna" }).ok, false);
	assert.equal(core.validateInput(core.ENTITY_FIELDS.deals, { title: "D", currency: "eur" }).value.currency, "EUR");
	assert.equal(core.validateInput(core.ENTITY_FIELDS.tickets, { subject: "S", priority: "whenever" }).ok, false);
	// Partial keeps only given fields; a link needs both halves.
	assert.deepEqual(core.validateInput(fields, { name: "B" }, { partial: true }).value, { name: "B" });
	assert.equal(
		core.validateInput(core.ACTIVITY_FIELDS, { entityType: "company", entityId: "co_1", title: "Hi", linkType: "task" }).ok,
		false,
	);
	assert.equal(
		core.validateInput(core.ACTIVITY_FIELDS, {
			entityType: "company", entityId: "co_1", title: "Hi", linkUrl: "//evil.example/x",
		}).ok,
		false,
	);
});

test("CSV export/import round-trips and reports bad rows", () => {
	const csv = core.rowsToCsv("companies", [
		{ id: "co_1", name: 'A, "quoted"', domain: "a.example", tags: ["vip", "klient"], ownerId: null },
	]);
	assert.match(csv, /"A, ""quoted"""/);
	const parsed = core.csvToInputs("companies", csv);
	assert.equal(parsed.ok, true);
	assert.equal(parsed.value.inputs[0].name, 'A, "quoted"');
	assert.deepEqual(parsed.value.inputs[0].tags, ["vip", "klient"]);
	const semicolon = core.csvToInputs("deals", "title;stage;valueMinor\nDeal;proposal;150000\nBad;nope;1\n");
	assert.equal(semicolon.value.inputs.length, 1);
	assert.equal(semicolon.value.inputs[0].valueMinor, 150000);
	assert.equal(semicolon.value.errors.length, 1);
	assert.equal(core.csvToInputs("companies", "Nope\n1\n").ok, false);
});

test("i18n has the same keys in EN and CS", () => {
	assert.deepEqual(Object.keys(i18n.CRM_STRINGS.cs).sort(), Object.keys(i18n.CRM_STRINGS.en).sort());
	assert.equal(i18n.crmText("cs", "crm.tab.deals"), "Dealy");
	assert.equal(i18n.crmText("en", "crm.importDone", { count: 2, errors: 1 }), "Imported 2 record(s), skipped 1.");
});

/* --------------------------------------------------------- service on SQLite */

function makeDb() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, disabled INTEGER DEFAULT 0, deleted_at INTEGER);
		CREATE TABLE contacts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT);
		CREATE TABLE calendar_events (id TEXT PRIMARY KEY, title TEXT, starts_at INTEGER);
		CREATE TABLE ep_tasks (id TEXT PRIMARY KEY, title TEXT, list_name TEXT, updated_at INTEGER);
		CREATE TABLE messages (id TEXT PRIMARY KEY, subject TEXT, from_addr TEXT, thread_id TEXT, created_at INTEGER);
		INSERT INTO users VALUES
			('admin1','a1@example.com','Admin One','admin',0,NULL),
			('admin2','a2@example.com','Admin Two','admin',0,NULL),
			('user1','u1@example.com','Plain User','user',0,NULL),
			('gone','gone@example.com','Gone Admin','admin',1,NULL);
		INSERT INTO contacts VALUES ('oc1','ada@example.com','Ada');
		INSERT INTO calendar_events VALUES ('ev1','Kickoff', 1000);
		INSERT INTO ep_tasks VALUES ('task1','Send offer','My Tasks', 1000);
		INSERT INTO messages VALUES ('msg1','Re: offer','ada@example.com','thread1', 1000);
	`);
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => sqlite.prepare(sql).get(...args) ?? null,
		all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
		run: async () => sqlite.prepare(sql).run(...args),
	});
	return { prepare: (sql) => wrap(sql) };
}

const admin = { id: "admin1", email: "a1@example.com", name: "Admin One", role: "admin" };
const plain = { id: "user1", email: "u1@example.com", name: "Plain User", role: "user" };

test("service: admin gate, CRUD, references, activities, overview, CSV", async () => {
	const db = makeDb();
	// Non-admins are refused by the service itself, not only by the routes.
	await assert.rejects(() => service.listEntities(db, plain, "companies"), /administrators only/);
	await assert.rejects(() => service.createEntity(db, plain, "companies", { name: "X" }), /administrators only/);
	await assert.rejects(() => service.crmOverview(db, plain), /administrators only/);

	const company = await service.createEntity(db, admin, "companies", {
		name: "Acme s.r.o.", domain: "acme.example", email: "info@acme.example", tags: ["klient"], ownerId: "admin1",
	});
	assert.equal(company.ownerId, "admin1");
	// Owner/assignee must be active admins.
	await assert.rejects(
		() => service.createEntity(db, admin, "companies", { name: "Y", ownerId: "user1" }),
		/active administrator/,
	);
	await assert.rejects(
		() => service.createEntity(db, admin, "companies", { name: "Y", ownerId: "gone" }),
		/active administrator/,
	);

	const contact = await service.createEntity(db, admin, "contacts", {
		companyId: company.id, name: "Ada", email: "ada@acme.example", contactId: "oc1",
	});
	assert.equal(contact.companyName, "Acme s.r.o.");
	await assert.rejects(
		() => service.createEntity(db, admin, "contacts", { name: "Bob", companyId: "co_nope" }),
		/Company not found/,
	);
	await assert.rejects(
		() => service.createEntity(db, admin, "contacts", { name: "Bob", contactId: "oc_nope" }),
		/OpenContacts contact not found/,
	);

	const deal = await service.createEntity(db, admin, "deals", {
		companyId: company.id, contactId: contact.id, title: "Web redesign", stage: "proposal",
		valueMinor: 15000000, currency: "CZK", probability: 60, assigneeId: "admin2", tags: ["web"],
	});
	assert.equal(deal.companyName, "Acme s.r.o.");
	const moved = await service.updateEntity(db, admin, "deals", deal.id, { stage: "won" });
	assert.equal(moved.stage, "won");
	assert.equal(moved.title, "Web redesign");

	const ticket = await service.createEntity(db, admin, "tickets", {
		companyId: company.id, contactId: contact.id, subject: "Login broken", priority: "urgent",
		assigneeId: "admin1", dueAt: Date.now() + 86400000,
	});
	assert.equal(ticket.resolvedAt, null);
	const resolved = await service.updateEntity(db, admin, "tickets", ticket.id, { status: "resolved" });
	assert.ok(resolved.resolvedAt > 0);
	const reopened = await service.updateEntity(db, admin, "tickets", ticket.id, { status: "open" });
	assert.equal(reopened.resolvedAt, null);

	// Activities with validated links into other modules.
	const note = await service.createActivity(db, admin, {
		entityType: "company", entityId: company.id, kind: "call", title: "Called Ada",
		linkType: "mail_thread", linkId: "thread1",
	});
	assert.equal(note.linkUrl, "/inbox/msg1");
	const meeting = await service.createActivity(db, admin, {
		entityType: "deal", entityId: deal.id, kind: "meeting", title: "Kickoff",
		linkType: "calendar_event", linkId: "ev1",
	});
	assert.equal(meeting.linkUrl, "/calendar?event=ev1");
	await assert.rejects(
		() => service.createActivity(db, admin, {
			entityType: "company", entityId: company.id, title: "Bad", linkType: "task", linkId: "task_nope",
		}),
		/Task not found/,
	);
	await assert.rejects(
		() => service.createActivity(db, admin, { entityType: "company", entityId: "co_nope", title: "Bad" }),
		/not found/,
	);
	const timeline = await service.listActivities(db, admin, { entityType: "company", entityId: company.id });
	assert.equal(timeline.length, 1);
	const options = await service.listLinkOptions(db, admin, "ada");
	assert.ok(options.some((option) => option.linkType === "contact" && option.linkId === "oc1"));
	assert.ok(options.some((option) => option.linkType === "mail_thread" && option.linkId === "msg1"));

	// Search + tag filter + overview.
	const found = await service.searchCrm(db, admin, "acme");
	assert.equal(found.companies.length, 1);
	assert.equal(found.deals.length, 1);
	const tagged = await service.listEntities(db, admin, "deals", { tag: "web" });
	assert.equal(tagged.total, 1);
	const overview = await service.crmOverview(db, admin);
	assert.equal(overview.counts.companies, 1);
	assert.deepEqual(overview.pipeline, [{ stage: "won", currency: "CZK", count: 1, totalMinor: 15000000 }]);
	assert.deepEqual(overview.openTickets, [{ priority: "urgent", count: 1 }]);
	assert.equal(overview.dueTickets.length, 1);
	const members = await service.listCrmMembers(db, admin);
	assert.deepEqual(members.map((member) => member.id), ["admin1", "admin2"]);

	// CSV export/import through the service.
	const exported = await service.exportEntityCsv(db, admin, "companies");
	assert.match(exported.csv, /Acme s\.r\.o\./);
	const imported = await service.importEntityCsv(db, admin, "companies", "name,email\nBeta,beta@example.com\n,noname@example.com\n");
	assert.equal(imported.imported, 1);
	assert.equal(imported.errors.length, 1);

	// Deleting a company nulls relations, keeps deal/ticket history.
	await service.deleteEntity(db, admin, "companies", company.id);
	const dealAfter = await service.getEntity(db, admin, "deals", deal.id);
	assert.equal(dealAfter.companyId, null);
	assert.equal((await service.listActivities(db, admin, { entityType: "company", entityId: company.id })).length, 0);
	await assert.rejects(() => service.getEntity(db, admin, "companies", company.id), /Not found/);
});

/* ------------------------------------------------------------ static wiring */

test("module is registered default-off, admin-only tile, scopes, migrations, backups, help", () => {
	const modules = readFileSync(join(root, "src/lib/workspace/modules.ts"), "utf8");
	assert.match(modules, /id: "crm", name: "OpenCRM"[^}]*defaultEnabled: false, appId: "app-crm"/);
	assert.doesNotMatch(modules, /id: "crm"[^}]*unavailable/);
	const availability = readFileSync(join(root, "src/lib/apps/availability-utils.ts"), "utf8");
	// The CRM tile rides on the admin role, like Admin itself.
	assert.match(availability, /account\.role === "admin"[\s\S]*app-crm.*\/crm.*apps\.crm/);
	const scopes = readFileSync(join(root, "src/lib/api/scopes.ts"), "utf8");
	assert.match(scopes, /"crm:read", "crm:write"/);
	const floating = readFileSync(join(root, "src/components/agent/floating-assistant.tsx"), "utf8");
	assert.match(floating, /"\/crm"/);
	const registry = readFileSync(join(root, "src/lib/tools/registry.ts"), "utf8");
	assert.match(registry, /crmTools\(env\)/);
	const tools = readFileSync(join(root, "src/lib/crm/tools.ts"), "utf8");
	assert.match(tools, /crm_add_activity[\s\S]*confirmInChat: true/);
	assert.match(tools, /pending_approval/);
	assert.match(tools, /checkModuleAccess\(context\.env\.DB, context\.user, "crm"/);
	for (const [dirName, tag] of [
		["drizzle/migrations", "0145_ep_crm.sql"],
		["drizzle/migrations-pg", "0069_ep_crm.sql"],
		["drizzle/migrations-mysql", "0069_ep_crm.sql"],
	]) {
		const path = join(root, dirName, tag);
		assert.ok(existsSync(path), path);
		const sql = readFileSync(path, "utf8");
		for (const table of ["ep_crm_companies", "ep_crm_contacts", "ep_crm_deals", "ep_crm_tickets", "ep_crm_activities"]) {
			assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${tag} ${table}`);
		}
		const journal = JSON.parse(readFileSync(join(root, dirName, "meta/_journal.json"), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === tag.replace(".sql", "")), `${tag} journal`);
	}
	assert.match(readFileSync(join(root, "drizzle/migrations-mysql/0069_ep_crm.sql"), "utf8"), /LONGTEXT/);
	for (const bundle of ["bundle.json", "bundle-postgres.json", "bundle-mysql.json"]) {
		assert.ok(
			readFileSync(join(root, "src/lib/migrations", bundle), "utf8").includes("ep_crm_companies"),
			`${bundle} carries the CRM migration`,
		);
	}
	for (const file of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const content = readFileSync(join(root, file), "utf8");
		for (const table of ["ep_crm_companies", "ep_crm_contacts", "ep_crm_deals", "ep_crm_tickets", "ep_crm_activities"]) {
			assert.ok(content.includes(`"${table}"`), `${file} ${table}`);
		}
	}
	// Fail-closed module gate + admin gate on the session API.
	const http = readFileSync(join(root, "src/lib/crm/http.ts"), "utf8");
	assert.match(http, /isWorkspaceModuleEnabled\(env\.DB, "crm"\)/);
	assert.match(http, /status: 404/);
	assert.match(http, /checkModuleAccess\(gate\.env\.DB, user, "crm"[\s\S]*status: 403/);
	const apiAuth = readFileSync(join(root, "src/lib/crm/api-auth.ts"), "utf8");
	assert.match(apiAuth, /hasModuleAccess\(gate\.env\.DB, key\.user, "crm"/);
	// Help article exists and the market article no longer calls CRM thinking-phase.
	const help = readFileSync(join(root, "src/lib/help/articles.ts"), "utf8");
	assert.match(help, /slug: "opencrm-companies-deals-tickets"/);
	assert.doesNotMatch(help, /Whiteboard, CRM, accounting/);
	// Icon + route title + apps menu fallback stay in step.
	assert.ok(existsSync(join(root, "public/icons/apps/crm.svg")));
	assert.match(readFileSync(join(root, "src/components/route-title-utils.ts"), "utf8"), /\["\/crm", "apps\.crm"\]/);
	assert.match(readFileSync(join(root, "src/components/apps-menu.tsx"), "utf8"), /app-crm.*\/crm.*apps\.crm/);
});

/* ------------------------------------------- PostgreSQL boolean regression */

test("service on PostgreSQL: members + owner check (users.disabled is BOOLEAN)", async (t) => {
	// Production QA 2026-12-21: every CRM tab showed HTTP 500 on a Postgres
	// install. listCrmMembers filtered `disabled = 0`, which is
	// `boolean = integer` there and throws; the page loads members in the
	// same Promise.all as the lists, so one 500 blanked all tabs. The
	// owner/assignee check had the same predicate (swallowed by exists(),
	// so every owner was refused). SQLite/MySQL tests cannot see this.
	let PGlite;
	try {
		({ PGlite } = await import("@electric-sql/pglite"));
	} catch {
		t.skip("@electric-sql/pglite not installed");
		return;
	}
	const pg = new PGlite();
	t.after(() => pg.close());
	await pg.exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, disabled BOOLEAN NOT NULL DEFAULT false, deleted_at BIGINT);
		INSERT INTO users VALUES
			('admin1','a1@example.com','Admin One','admin',false,NULL),
			('gone','gone@example.com','Gone Admin','admin',true,NULL),
			('user1','u1@example.com','Plain User','user',false,NULL);
		CREATE TABLE contacts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT);
		CREATE TABLE calendar_events (id TEXT PRIMARY KEY, title TEXT, starts_at BIGINT);
		CREATE TABLE ep_tasks (id TEXT PRIMARY KEY, title TEXT, list_name TEXT, updated_at BIGINT);
		CREATE TABLE messages (id TEXT PRIMARY KEY, subject TEXT, from_addr TEXT, thread_id TEXT, created_at BIGINT);
	`);
	const numbered = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
	const wrap = (sql, args = []) => ({
		bind: (...next) => wrap(sql, next),
		first: async () => (await pg.query(numbered(sql), args)).rows[0] ?? null,
		all: async () => ({ results: (await pg.query(numbered(sql), args)).rows }),
		run: async () => { await pg.query(numbered(sql), args); },
	});
	const db = { prepare: (sql) => wrap(sql) };
	// The six calls the CRM page fires on load, plus an owner assignment.
	const overview = await service.crmOverview(db, admin);
	assert.equal(overview.counts.companies, 0);
	for (const entity of ["companies", "contacts", "deals", "tickets"]) {
		assert.deepEqual((await service.listEntities(db, admin, entity, { limit: 200 })).items, []);
	}
	assert.deepEqual((await service.listCrmMembers(db, admin)).map((member) => member.id), ["admin1"]);
	const company = await service.createEntity(db, admin, "companies", { name: "Acme", ownerId: "admin1" });
	assert.equal(company.ownerId, "admin1");
	await assert.rejects(
		() => service.createEntity(db, admin, "companies", { name: "Y", ownerId: "gone" }),
		/active administrator/,
	);
	// The dialect-safe predicate, and no integer comparison left in CRM SQL.
	const source = readFileSync(join(root, "src/lib/crm/service.ts"), "utf8");
	assert.doesNotMatch(source, /AND disabled = 0|disabled = 0 AND/);
	assert.match(source, /disabled IS NOT TRUE/);
	// MySQL cannot index TEXT without a prefix length (migration + lazy DDL).
	assert.match(readFileSync(join(root, "drizzle/migrations-mysql/0069_ep_crm.sql"), "utf8"), /ep_crm_companies \(name\(191\)\)/);
	assert.match(readFileSync(join(root, "src/lib/crm/store.ts"), "utf8"), /name\(191\)/);
});

test("patch46: warehouse links are best-effort and cleaned up on delete", async () => {
	const db = makeDb();
	const company = await service.createEntity(db, admin, "companies", { name: "Linked s.r.o." });
	// Warehouse tables do not exist yet: empty, not a 500.
	assert.deepEqual(await service.listWarehouseLinksForCrm(db, admin, "company", company.id), []);
	await assert.rejects(
		() => service.listWarehouseLinksForCrm(db, admin, "ticket", company.id), /company.*deal/);
	const exec = async (sql, ...binds) => db.prepare(sql).bind(...binds).run();
	await exec("CREATE TABLE ep_warehouse_items (id TEXT PRIMARY KEY, sku TEXT, name TEXT, unit TEXT)");
	await exec("CREATE TABLE ep_warehouse_stock (item_id TEXT, qty_milli INTEGER)");
	await exec(`CREATE TABLE ep_warehouse_crm_links (
		id TEXT PRIMARY KEY, item_id TEXT, crm_entity_type TEXT, crm_entity_id TEXT,
		created_by TEXT, created_at INTEGER)`);
	await exec("INSERT INTO ep_warehouse_items VALUES ('item1', 'WID-1', 'Widget', 'pcs')");
	await exec("INSERT INTO ep_warehouse_stock VALUES ('item1', 7000)");
	await exec("INSERT INTO ep_warehouse_crm_links VALUES ('l1', 'item1', 'company', ?, 'admin1', 1)", company.id);
	const links = await service.listWarehouseLinksForCrm(db, admin, "company", company.id);
	assert.equal(links.length, 1);
	assert.equal(links[0].sku, "WID-1");
	assert.equal(links[0].totalMilli, 7000);
	await service.deleteEntity(db, admin, "companies", company.id);
	assert.deepEqual(await service.listWarehouseLinksForCrm(db, admin, "company", company.id), [],
		"deleting the company removes its warehouse link rows");
});

test("patch46 wiring: read-level grants cannot write; detail + kanban UI", () => {
	const handlers = readFileSync(join(root, "src/lib/crm/route-handlers.ts"), "utf8");
	assert.match(handlers, /write \? "write" : "read"/);
	for (const route of [
		"src/app/api/crm/activities/route.ts",
		"src/app/api/crm/activities/[id]/route.ts",
		"src/app/api/crm/import/route.ts",
	]) {
		assert.match(readFileSync(join(root, route), "utf8"), /requireCrmAdmin\(request, "write"\)/, route);
	}
	const view = readFileSync(join(root, "src/components/crm/crm-entity-view.tsx"), "utf8");
	assert.match(view, /KANBAN_PER_STAGE = 200/);
	assert.match(view, /stage: oneStage/, "kanban fetches per stage, not one 50-row page");
	assert.match(view, /CrmRecordDetail/);
	const detail = readFileSync(join(root, "src/components/crm/crm-record-detail.tsx"), "utf8");
	assert.match(detail, /\/api\/crm\/activities/);
	assert.match(detail, /method: "PATCH"|jsonInit\("PATCH"/);
	assert.match(detail, /warehouse-links/);
});
