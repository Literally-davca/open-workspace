import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-automate-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		definition: join(root, "src/lib/automate/definition.ts"),
		engine: join(root, "src/lib/automate/engine.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const definition = await import(pathToFileURL(join(dir, "definition.mjs")).href);
const engine = await import(pathToFileURL(join(dir, "engine.mjs")).href);
const {
	AUTOMATE_TEMPLATES, canEditFlow, canViewFlow, driveTriggerMatches, emptyContext,
	evaluateCondition, formTriggerMatches, mailTriggerMatches, parseAiFlowProposal,
	parseCron, redactSecrets, renderTemplate, scheduleSlotKey, validateDefinition,
} = definition;
const { executeDefinition } = engine;

const ctx = (trigger = {}, variables = {}) =>
	emptyContext({ id: "flow1", name: "Test" }, "run1", trigger, variables);

const validFlow = {
	version: 1,
	trigger: { type: "mail", params: { fromContains: "boss@" } },
	steps: [
		{ id: "task", type: "create_task", params: { title: "{{trigger.subject}}" } },
	],
	variables: {},
};

test("validateDefinition accepts a catalog flow and drops unknown params", () => {
	const result = validateDefinition({
		...validFlow,
		steps: [{ id: "task", type: "create_task", params: { title: "X", evil: "rm -rf" } }],
	});
	assert.equal(result.ok, true);
	assert.deepEqual(result.definition.steps[0].params, { title: "X" });
});

test("validateDefinition rejects unknown triggers, steps and missing required params", () => {
	assert.equal(validateDefinition({ trigger: { type: "telepathy", params: {} }, steps: [] }).ok, false);
	assert.equal(validateDefinition({ trigger: { type: "manual", params: {} }, steps: [{ id: "a", type: "launch_missiles", params: {} }] }).ok, false);
	const missing = validateDefinition({ trigger: { type: "manual", params: {} }, steps: [{ id: "a", type: "send_mail", params: { to: "a@b.c" } }] });
	assert.equal(missing.ok, false);
	assert.ok(missing.errors.some((error) => error.includes("subject")));
});

test("validateDefinition rejects bad schedules and bad variable names", () => {
	const badCron = validateDefinition({ trigger: { type: "schedule", params: { mode: "cron", cron: "not a cron" } }, steps: [] });
	assert.equal(badCron.ok, false);
	const badInterval = validateDefinition({ trigger: { type: "schedule", params: { mode: "interval", everyMinutes: "1" } }, steps: [] });
	assert.equal(badInterval.ok, false);
	const badVariable = validateDefinition({ trigger: { type: "manual", params: {} }, steps: [], variables: { "not a name": "x" } });
	assert.equal(badVariable.ok, false);
	const good = validateDefinition({ trigger: { type: "schedule", params: { mode: "weekly", time: "08:00", weekdays: "1,2,3,4,5", timeZone: "Europe/Prague" } }, steps: [] });
	assert.equal(good.ok, true);
});

test("every built-in template is a valid definition", () => {
	for (const template of AUTOMATE_TEMPLATES) {
		const result = validateDefinition(template.definition);
		assert.equal(result.ok, true, `${template.id}: ${result.ok ? "" : result.errors.join("; ")}`);
	}
});

test("renderTemplate substitutes paths, escapes literals and HTML, and hides prototypes", () => {
	const context = ctx({ subject: "<b>Faktura</b>", from: "boss@example.com" }, { greeting: "Ahoj" });
	assert.equal(renderTemplate("{{trigger.subject}} od {{trigger.from}}", context), "<b>Faktura</b> od boss@example.com");
	assert.equal(renderTemplate("{{variables.greeting}} \\{{trigger.subject}}", context), "Ahoj {{trigger.subject}}");
	assert.equal(renderTemplate("{{trigger.subject}}", context, { escapeHtml: true }), "&lt;b&gt;Faktura&lt;/b&gt;");
	assert.equal(renderTemplate("{{trigger.missing}}x", context), "x");
	assert.equal(renderTemplate("{{trigger.constructor}}", context), "");
});

test("evaluateCondition covers comparison operators", () => {
	const context = ctx({ subject: "Faktura 2026-12", total: "1500" });
	assert.equal(evaluateCondition({ left: "{{trigger.subject}}", operator: "contains", right: "faktura" }, context), true);
	assert.equal(evaluateCondition({ left: "{{trigger.subject}}", operator: "not_contains", right: "objednávka" }, context), true);
	assert.equal(evaluateCondition({ left: "{{trigger.total}}", operator: "greater_than", right: "1000" }, context), true);
	assert.equal(evaluateCondition({ left: "{{trigger.total}}", operator: "less_than", right: "1000" }, context), false);
	assert.equal(evaluateCondition({ left: "{{trigger.missing}}", operator: "is_empty" }, context), true);
	assert.equal(evaluateCondition({ left: "{{trigger.subject}}", operator: "matches", right: "^Faktura \\d{4}" }, context), true);
	assert.equal(evaluateCondition({ left: "x", operator: "matches", right: "(" }, context), false);
	assert.equal(evaluateCondition({ left: "Ano", operator: "equals", right: "ano" }, context), true);
});

test("trigger matchers filter mail, forms and Drive items", () => {
	assert.equal(mailTriggerMatches({ fromContains: "boss@" }, { from: "Boss <boss@example.com>", subject: "Hi", mailboxId: "m1" }), true);
	assert.equal(mailTriggerMatches({ subjectContains: "faktura" }, { from: "a@b.c", subject: "Objednávka", mailboxId: "m1" }), false);
	assert.equal(mailTriggerMatches({ mailboxId: "m2" }, { from: "a@b.c", subject: "x", mailboxId: "m1" }), false);
	assert.equal(formTriggerMatches({}, "form1"), true);
	assert.equal(formTriggerMatches({ formId: "form2" }, "form1"), false);
	assert.equal(driveTriggerMatches({ kind: "file", nameContains: ".pdf" }, { name: "Smlouva.pdf", kind: "file", parentId: null }), true);
	assert.equal(driveTriggerMatches({ folderId: "fld1" }, { name: "x", kind: "file", parentId: null }), false);
});

test("scheduleSlotKey: daily stays due, weekly respects weekdays, interval buckets, cron matches", () => {
	// 2026-12-17 is a Thursday; 07:30 UTC = 08:30 in Prague (CET).
	const thursdayMorning = new Date("2026-12-17T07:30:00Z");
	assert.equal(scheduleSlotKey({ mode: "daily", time: "08:00", timeZone: "Europe/Prague" }, thursdayMorning), "daily:2026-12-17");
	assert.equal(scheduleSlotKey({ mode: "daily", time: "09:00", timeZone: "Europe/Prague" }, thursdayMorning), null);
	assert.equal(scheduleSlotKey({ mode: "weekly", time: "08:00", weekdays: "1,2,3,4,5", timeZone: "Europe/Prague" }, thursdayMorning), "weekly:2026-12-17");
	assert.equal(scheduleSlotKey({ mode: "weekly", time: "08:00", weekdays: "0,6", timeZone: "Europe/Prague" }, thursdayMorning), null);
	const bucket = scheduleSlotKey({ mode: "interval", everyMinutes: "15" }, thursdayMorning);
	assert.equal(bucket, scheduleSlotKey({ mode: "interval", everyMinutes: "15" }, new Date("2026-12-17T07:44:00Z")));
	assert.notEqual(bucket, scheduleSlotKey({ mode: "interval", everyMinutes: "15" }, new Date("2026-12-17T07:45:00Z")));
	assert.equal(scheduleSlotKey({ mode: "cron", cron: "30 8 * * 1-5", timeZone: "Europe/Prague" }, thursdayMorning), "cron:2026-12-17T08:30");
	assert.equal(scheduleSlotKey({ mode: "cron", cron: "0 8 * * 1-5", timeZone: "Europe/Prague" }, thursdayMorning), null);
	assert.ok(parseCron("*/15 9-17 * * 1-5"));
	assert.equal(parseCron("61 * * * *"), null);
	assert.equal(parseCron("* * * *"), null);
});

test("permissions: owner edits, shared viewer only views, strangers nothing", () => {
	const flow = { ownerId: "owner", sharedViewerIds: ["viewer"] };
	assert.equal(canViewFlow(flow, "owner"), true);
	assert.equal(canEditFlow(flow, "owner"), true);
	assert.equal(canViewFlow(flow, "viewer"), true);
	assert.equal(canEditFlow(flow, "viewer"), false);
	assert.equal(canViewFlow(flow, "stranger"), false);
	assert.equal(canEditFlow(flow, "stranger"), false);
});

test("redactSecrets masks token-like fields for run history", () => {
	const redacted = redactSecrets({ token: "abc", nested: { password: "x", subject: "Faktura" }, list: [{ apiKey: "k" }] });
	assert.equal(redacted.token, "•••");
	assert.equal(redacted.nested.password, "•••");
	assert.equal(redacted.nested.subject, "Faktura");
	assert.equal(redacted.list[0].apiKey, "•••");
});

test("parseAiFlowProposal extracts and validates JSON, rejects garbage", () => {
	const good = parseAiFlowProposal(
		'Here is your flow:\n```json\n{"name":"Mail to task","definition":{"version":1,"trigger":{"type":"mail","params":{}},"steps":[{"id":"t","type":"create_task","params":{"title":"{{trigger.subject}}"}}],"variables":{}}}\n```',
	);
	assert.equal(good.ok, true);
	assert.equal(good.name, "Mail to task");
	assert.equal(good.definition.steps[0].type, "create_task");

	const bare = parseAiFlowProposal('{"version":1,"trigger":{"type":"manual","params":{}},"steps":[],"variables":{}}');
	assert.equal(bare.ok, true);

	assert.equal(parseAiFlowProposal("I cannot help with that.").ok, false);
	assert.equal(parseAiFlowProposal('{"definition":{"trigger":{"type":"nope","params":{}},"steps":[]}}').ok, false);
	// A proposal inventing an action outside the catalog never validates.
	assert.equal(
		parseAiFlowProposal('{"name":"x","definition":{"trigger":{"type":"manual","params":{}},"steps":[{"id":"a","type":"delete_everything","params":{}}]}}').ok,
		false,
	);
});

const flowDef = (steps) => ({ version: 1, trigger: { type: "manual", params: {} }, steps, variables: {} });

test("engine runs steps in order and threads variables through outputs", async () => {
	const calls = [];
	const outcome = await executeDefinition(
		flowDef([
			{ id: "summary", type: "ai", params: { mode: "summarize", input: "{{trigger.body}}", saveAs: "summary" } },
			{ id: "task", type: "create_task", params: { title: "{{variables.summary}}" } },
		]),
		ctx({ body: "Dlouhý e-mail" }),
		async (step, params) => {
			calls.push([step.id, params]);
			return step.id === "summary" ? { text: "Krátké shrnutí" } : { taskId: "task_1" };
		},
	);
	assert.equal(outcome.status, "succeeded");
	assert.equal(calls[1][1].title, "Krátké shrnutí");
	assert.equal(outcome.context.steps.task.taskId, "task_1");
	assert.deepEqual(outcome.stepResults.map((r) => r.status), ["success", "success"]);
});

test("engine condition step stops the run or skips the next step", async () => {
	const executor = async () => ({ ok: true });
	const stopped = await executeDefinition(
		flowDef([
			{ id: "gate", type: "condition", params: { left: "{{trigger.subject}}", operator: "contains", right: "faktura", onFalse: "stop" } },
			{ id: "task", type: "create_task", params: { title: "x" } },
		]),
		ctx({ subject: "Objednávka" }),
		executor,
	);
	assert.equal(stopped.status, "skipped");
	assert.equal(stopped.stepResults.length, 1);

	const skippedNext = await executeDefinition(
		flowDef([
			{ id: "gate", type: "condition", params: { left: "a", operator: "equals", right: "b", onFalse: "skip_next" } },
			{ id: "task", type: "create_task", params: { title: "x" } },
			{ id: "note", type: "notify", params: { title: "done" } },
		]),
		ctx(),
		executor,
	);
	assert.equal(skippedNext.status, "succeeded");
	assert.deepEqual(skippedNext.stepResults.map((r) => r.status), ["success", "skipped", "success"]);
});

test("engine per-step condition skips only that step", async () => {
	const outcome = await executeDefinition(
		flowDef([
			{
				id: "task", type: "create_task", params: { title: "x" },
				condition: { left: "{{trigger.total}}", operator: "greater_than", right: "1000" },
			},
			{ id: "note", type: "notify", params: { title: "done" } },
		]),
		ctx({ total: "10" }),
		async () => ({ ok: true }),
	);
	assert.equal(outcome.status, "succeeded");
	assert.deepEqual(outcome.stepResults.map((r) => r.status), ["skipped", "success"]);
});

test("engine pauses at approval and resumes with the decision", async () => {
	const definition = flowDef([
		{ id: "approve", type: "approval", params: { title: "Schválit {{trigger.subject}}?" } },
		{ id: "archive", type: "move_mail", params: { destination: "archived" } },
	]);
	const executor = async () => ({ messageId: "m1" });
	const paused = await executeDefinition(definition, ctx({ subject: "Faktura" }), executor);
	assert.equal(paused.status, "waiting_approval");
	assert.equal(paused.nextIndex, 0);
	assert.equal(paused.approvalStep.id, "approve");

	const approvedContext = paused.context;
	approvedContext.approvals.approve = { decision: "approved", decidedBy: "owner" };
	const resumed = await executeDefinition(definition, approvedContext, executor, {
		startIndex: paused.nextIndex,
		priorResults: paused.stepResults,
	});
	assert.equal(resumed.status, "succeeded");
	assert.equal(resumed.context.steps.approve.decision, "approved");

	const rejectedContext = ctx({ subject: "Faktura" });
	rejectedContext.approvals.approve = { decision: "rejected", decidedBy: "owner" };
	const rejected = await executeDefinition(definition, rejectedContext, executor);
	assert.equal(rejected.status, "rejected");
	assert.equal(rejected.stepResults.length, 1);
});

test("engine records step failures and timeouts without running further steps", async () => {
	const failed = await executeDefinition(
		flowDef([
			{ id: "task", type: "create_task", params: { title: "x" } },
			{ id: "note", type: "notify", params: { title: "never" } },
		]),
		ctx(),
		async () => { throw new Error("tasks module is disabled"); },
	);
	assert.equal(failed.status, "failed");
	assert.equal(failed.stepResults.length, 1);
	assert.match(failed.error, /disabled/);

	const timedOut = await executeDefinition(
		flowDef([{ id: "slow", type: "create_task", params: { title: "x" } }]),
		ctx(),
		() => new Promise(() => {}),
		{ stepTimeoutMs: 20 },
	);
	assert.equal(timedOut.status, "failed");
	assert.match(timedOut.error, /timed out/);
});

test("engine masks secrets in recorded step input", async () => {
	const outcome = await executeDefinition(
		flowDef([{ id: "hook", type: "notify", params: { title: "x" } }]),
		ctx({ token: "super-secret" }),
		async () => ({ token: "super-secret", ok: true }),
	);
	assert.equal(outcome.stepResults[0].output.token, "•••");
	assert.equal(outcome.stepResults[0].output.ok, true);
});
