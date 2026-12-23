import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-automate-permissions-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		definition: join(root, "src/lib/automate/definition.ts"),
		events: join(root, "src/lib/automate/events.ts"),
		"code-step": join(root, "src/lib/automate/code-step.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const definition = await import(pathToFileURL(join(dir, "definition.mjs")).href);
const events = await import(pathToFileURL(join(dir, "events.mjs")).href);
const codeStep = await import(pathToFileURL(join(dir, "code-step.mjs")).href);
const {
	STEP_CATALOG, TRIGGER_CATALOG, STEP_MODULE_REQUIREMENT, TRIGGER_MODULE_REQUIREMENT,
	moduleEventTriggerMatches, validateDefinition,
} = definition;
const { emitAutomateModuleEvent } = events;
const { assertFetchAllowed, performGuardedFetch } = codeStep;

const read = (path) => readFileSync(join(root, path), "utf8");

/* ------------------------------------------------------- permission matrix */

test("every trigger and step has an explicit module-access requirement", () => {
	for (const entry of TRIGGER_CATALOG) {
		assert.ok(entry.type in TRIGGER_MODULE_REQUIREMENT, `trigger ${entry.type}`);
	}
	for (const entry of STEP_CATALOG) {
		assert.ok(entry.type in STEP_MODULE_REQUIREMENT, `step ${entry.type}`);
	}
	// Business-module triggers read; business-module writes write.
	assert.deepEqual(TRIGGER_MODULE_REQUIREMENT.crm_event, { moduleId: "crm", level: "read" });
	assert.deepEqual(TRIGGER_MODULE_REQUIREMENT.warehouse_event, { moduleId: "warehouse", level: "read" });
	assert.deepEqual(TRIGGER_MODULE_REQUIREMENT.tables_event, { moduleId: "tables", level: "read" });
	assert.deepEqual(TRIGGER_MODULE_REQUIREMENT.accounting_event, { moduleId: "accounting", level: "read" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.crm_create_deal, { moduleId: "crm", level: "write" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.warehouse_find_item, { moduleId: "warehouse", level: "read" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.tables_query_records, { moduleId: "tables", level: "read" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.accounting_create_draft_invoice, { moduleId: "accounting", level: "write" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.dashboards_report, { moduleId: "dashboards", level: "read" });
	// Older steps are enforced too, not just the new ones.
	assert.deepEqual(STEP_MODULE_REQUIREMENT.send_mail, { moduleId: "mail", level: "write" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.create_task, { moduleId: "tasks", level: "write" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.create_drive_file, { moduleId: "drive", level: "write" });
	assert.deepEqual(STEP_MODULE_REQUIREMENT.site_publish, { moduleId: "sites", level: "write" });
	assert.equal(STEP_MODULE_REQUIREMENT.http_request, null);
});

test("executor and dispatcher enforce the matrix centrally", () => {
	const actions = read("src/lib/automate/actions.ts");
	assert.match(actions, /STEP_MODULE_REQUIREMENT\[step\.type\]/);
	assert.match(actions, /ownerHasModuleAccess/);
	// No step may call requireModule without the owner any more.
	assert.doesNotMatch(actions, /requireModule\(runtime\.env, "[a-z]+"\)/);
	const service = read("src/lib/automate/service.ts");
	assert.match(service, /TRIGGER_MODULE_REQUIREMENT\[definition\.trigger\.type\]/);
	assert.match(service, /dispatchModuleEvents/);
	assert.match(service, /dispatchTimedModuleEvents/);
});

/* ------------------------------------------------------------ new catalog */

test("new business actions are in the catalog with EN+CS labels and validate", () => {
	const expected = [
		"crm_create_deal", "crm_create_ticket", "crm_update_record",
		"warehouse_create_transfer", "warehouse_find_item",
		"tables_update_record", "tables_query_records",
		"accounting_create_draft_invoice", "dashboards_report",
	];
	for (const type of expected) {
		const entry = STEP_CATALOG.find((item) => item.type === type);
		assert.ok(entry, type);
		assert.ok(entry.en && entry.cs && entry.descriptionEn && entry.descriptionCs, type);
		for (const field of entry.fields) assert.ok(field.en && field.cs, `${type}.${field.key}`);
	}
	const flow = (steps) => ({ version: 1, trigger: { type: "manual", params: {} }, steps, variables: {} });
	assert.equal(validateDefinition(flow([{ id: "a", type: "crm_create_deal", params: { title: "Deal", stage: "won" } }])).ok, true);
	assert.equal(validateDefinition(flow([{ id: "a", type: "crm_create_deal", params: { title: "Deal", stage: "banana" } }])).ok, false);
	assert.equal(validateDefinition(flow([{ id: "a", type: "accounting_create_draft_invoice", params: { partnerName: "ACME", itemDescription: "Work", amountMinor: "10000" } }])).ok, true);
	assert.equal(validateDefinition(flow([{ id: "a", type: "tables_query_records", params: { tableId: "t1", saveAs: "not a var" } }])).ok, false);
});

test("legacy crm_create_activity summary flows still validate", () => {
	const legacy = {
		version: 1, trigger: { type: "manual", params: {} },
		steps: [{ id: "a", type: "crm_create_activity", params: { entityType: "deal", entityId: "dl_1", summary: "Called them" } }],
		variables: {},
	};
	assert.equal(validateDefinition(legacy).ok, true);
	const actions = read("src/lib/automate/actions.ts");
	assert.match(actions, /title,?\n?\s*body,?/);
	assert.doesNotMatch(actions, /summary: params\.summary/);
});

test("accounting expense goes through the service, not invented columns", () => {
	const actions = read("src/lib/automate/actions.ts");
	assert.match(actions, /saveTransaction\(/);
	assert.doesNotMatch(actions, /INSERT INTO ep_accounting_transactions/);
	assert.doesNotMatch(actions, /direction, tx_date/);
});

/* --------------------------------------------------------- module triggers */

test("moduleEventTriggerMatches honours event and table filters", () => {
	assert.equal(moduleEventTriggerMatches({ event: "deal_created" }, { event: "deal_created" }), true);
	assert.equal(moduleEventTriggerMatches({ event: "deal_created" }, { event: "ticket_created" }), false);
	assert.equal(moduleEventTriggerMatches({}, { event: "record_updated" }), true);
	assert.equal(moduleEventTriggerMatches({ tableId: "t1" }, { event: "record_created", tableId: "t1" }), true);
	assert.equal(moduleEventTriggerMatches({ tableId: "t1" }, { event: "record_created", tableId: "t2" }), false);
});

test("module services emit automate events from their write paths", () => {
	assert.match(read("src/lib/crm/service.ts"), /event: entity === "deals" \? "deal_created" : "ticket_created"/);
	assert.match(read("src/lib/crm/service.ts"), /"deal_stage_changed"/);
	assert.match(read("src/lib/warehouse/service.ts"), /"movement_posted"/);
	assert.match(read("src/lib/warehouse/service.ts"), /"low_stock"/);
	assert.match(read("src/lib/tables/service.ts"), /"record_created"/);
	assert.match(read("src/lib/tables/service.ts"), /"record_updated"/);
	assert.match(read("src/lib/accounting/service.ts"), /"invoice_issued"/);
	assert.match(read("src/lib/accounting/service.ts"), /"invoice_paid"/);
	const service = read("src/lib/automate/service.ts");
	assert.match(service, /"invoice_overdue"/);
	assert.match(service, /"expiry_soon"/);
});

test("outbox emit appends a bounded row and never throws", async () => {
	const sqlite = new DatabaseSync(":memory:");
	const db = {
		prepare(sql) {
			const statement = sqlite.prepare(sql);
			return {
				bind: (...values) => ({ run: async () => statement.run(...values) }),
				run: async () => statement.run(),
			};
		},
	};
	await emitAutomateModuleEvent(db, {
		triggerType: "crm_event", event: "deal_created", dedupeKey: "crm:deal_created:dl_1",
		payload: { event: "deal_created", entityId: "dl_1" }, artifactKind: "crm_deal", artifactRefId: "dl_1",
	});
	const rows = sqlite.prepare("SELECT trigger_type, event, dedupe_key, artifact_kind FROM ep_automate_events").all();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].dedupe_key, "crm:deal_created:dl_1");
	// A broken database must not break the module write.
	await emitAutomateModuleEvent({ prepare() { throw new Error("no db"); } }, {
		triggerType: "crm_event", event: "deal_created", dedupeKey: "x", payload: {},
	});
});

/* ------------------------------------------------------------ HTTP hardening */

const publicResolver = async () => ["93.184.216.34"];
const privateResolver = async () => ["10.0.0.5"];

test("http step SSRF guard: no allowlist, but private/rebinding hosts blocked", async () => {
	await assert.rejects(assertFetchAllowed("https://127.0.0.1/", null, publicResolver, "HTTP request"), /private/);
	await assert.rejects(assertFetchAllowed("https://169.254.169.254/latest/meta-data", null, publicResolver, "HTTP request"), /private/);
	await assert.rejects(assertFetchAllowed("https://[::1]/", null, publicResolver, "HTTP request"), /private/);
	await assert.rejects(assertFetchAllowed("https://localhost/", null, publicResolver, "HTTP request"), /local/);
	await assert.rejects(assertFetchAllowed("https://evil.example.com/", null, privateResolver, "HTTP request"), /private\/local/);
	await assert.rejects(assertFetchAllowed("http://example.com/", null, publicResolver, "HTTP request"), /only https/);
	await assert.rejects(assertFetchAllowed("https://example.com:8443/", null, publicResolver, "HTTP request"), /port/);
	await assert.rejects(assertFetchAllowed("https://user:pass@example.com/", null, publicResolver, "HTTP request"), /credentials/);
	const ok = await assertFetchAllowed("https://example.com/hook", null, publicResolver, "HTTP request");
	assert.equal(ok.hostname, "example.com");
});

test("guarded fetch re-validates redirects and caps response size", async () => {
	const redirectToPrivate = async () => ({
		status: 302,
		headers: { get: (name) => (name === "location" ? "https://127.0.0.1/admin" : null), forEach: () => {} },
		body: null,
		arrayBuffer: async () => new ArrayBuffer(0),
	});
	await assert.rejects(
		performGuardedFetch(
			{ url: "https://example.com/", method: "GET" },
			{ domains: null, timeoutMs: 5_000, maxResponseBytes: 1024, maxRequestBytes: 1024, label: "HTTP request", deps: { fetchImpl: redirectToPrivate, resolveHost: publicResolver } },
		),
		/private/,
	);
	const huge = async () => ({
		status: 200,
		headers: { get: () => null, forEach: () => {} },
		body: null,
		arrayBuffer: async () => new Uint8Array(2048).buffer,
	});
	await assert.rejects(
		performGuardedFetch(
			{ url: "https://example.com/", method: "GET" },
			{ domains: null, timeoutMs: 5_000, maxResponseBytes: 1024, maxRequestBytes: 1024, label: "HTTP request", deps: { fetchImpl: huge, resolveHost: publicResolver } },
		),
		/too large/,
	);
	const fine = async () => ({
		status: 200,
		headers: { get: () => null, forEach: () => {} },
		body: null,
		arrayBuffer: async () => new TextEncoder().encode('{"ok":true}').buffer,
	});
	const result = await performGuardedFetch(
		{ url: "https://example.com/", method: "POST", body: "{}" },
		{ domains: null, timeoutMs: 5_000, maxResponseBytes: 1024, maxRequestBytes: 1024, label: "HTTP request", deps: { fetchImpl: fine, resolveHost: publicResolver } },
	);
	assert.equal(result.status, 200);
	assert.equal(result.text, '{"ok":true}');
});

/* --------------------------------------------------------------------- UI */

test("automate sub-routes exist and share the app component", () => {
	for (const path of [
		"src/app/automate/page.tsx",
		"src/app/automate/[id]/page.tsx",
		"src/app/automate/templates/page.tsx",
		"src/app/automate/runs/page.tsx",
		"src/app/automate/approvals/page.tsx",
	]) {
		assert.match(read(path), /AutomateApp/, path);
	}
	const app = read("src/components/automate/automate-app.tsx");
	assert.match(app, /\/automate\/templates/);
	assert.match(app, /\/automate\/runs/);
	assert.match(app, /\/automate\/approvals/);
	assert.match(app, /router\.push\(`\/automate\/\$\{flow\.id\}`\)/);
});
