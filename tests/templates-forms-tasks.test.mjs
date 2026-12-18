import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Bundled like tests/planner.test.mjs: the lib modules use extensionless
// relative imports that plain Node cannot resolve.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-templates-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		forms: join(root, "src/lib/workspace/forms.ts"),
		planner: join(root, "src/lib/workspace/planner-utils.ts"),
		templates: join(root, "src/lib/workspace/templates.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const { FORM_TEMPLATES, formTemplateContent, localizeFormTemplate, parseFormTemplateContent } =
	await import(pathToFileURL(join(dir, "forms.mjs")).href);
const {
	TASK_TEMPLATES,
	localizeTaskTemplate,
	parsePlanTemplateContent,
	planTemplateContent,
	planTemplateContentFromPlan,
} = await import(pathToFileURL(join(dir, "planner.mjs")).href);
const { anyTemplatePreviewLines, builtinTemplates, findBuiltinTemplate, isTemplateKind, isValidAnyTemplateContent } =
	await import(pathToFileURL(join(dir, "templates.mjs")).href);

test("builtin form templates cover the gallery set in cs and en with real fields", () => {
	const gallery = builtinTemplates("form", "en");
	assert.deepEqual(
		gallery.map((tpl) => tpl.id).sort(),
		["feedback", "job-application", "order", "rsvp", "satisfaction", "vacation"],
		"blank stays out of the gallery, the rest is there",
	);
	for (const raw of FORM_TEMPLATES) {
		assert.ok(raw.category, `${raw.id} category`);
		assert.ok(raw.cs?.name && raw.cs?.fields?.length, `${raw.id} cs variant`);
		for (const locale of ["en", "cs"]) {
			const tpl = localizeFormTemplate(raw, locale);
			const content = formTemplateContent(tpl);
			assert.equal(isValidAnyTemplateContent("form", content), true, `${raw.id} ${locale} content valid`);
			const parsed = parseFormTemplateContent(content);
			assert.equal(parsed.fields.length, tpl.fields.length, `${raw.id} ${locale} fields round-trip`);
			assert.ok(anyTemplatePreviewLines("form", content).length > 0, `${raw.id} ${locale} preview`);
		}
	}
	const vacation = findBuiltinTemplate("form", "vacation", "cs");
	assert.equal(vacation.name, "Žádost o dovolenou");
	assert.ok(anyTemplatePreviewLines("form", vacation.content).some((line) => line.includes("dovolenou") || line.includes("volna")));
});

test("form template content validation refuses broken definitions", () => {
	assert.equal(parseFormTemplateContent(""), null);
	assert.equal(parseFormTemplateContent("{broken"), null);
	assert.equal(parseFormTemplateContent(JSON.stringify({ fields: [] })), null, "no questions");
	assert.equal(
		parseFormTemplateContent(
			JSON.stringify({
				fields: [
					{ id: "q1", type: "short_text", label: "A", required: true },
					{ id: "q1", type: "short_text", label: "B", required: false },
				],
			}),
		),
		null,
		"duplicate field ids",
	);
	assert.equal(
		parseFormTemplateContent(JSON.stringify({ fields: [{ id: "q1", type: "nope", label: "A" }] })),
		null,
		"unknown field type",
	);
	const ok = parseFormTemplateContent(
		JSON.stringify({
			description: "D",
			themeColor: "red; background:url(x)",
			fields: [{ id: "q1", type: "rating", label: "Score", required: true, scaleMinLabel: "Low" }],
		}),
	);
	assert.equal(ok.themeColor, undefined, "invalid theme color is dropped, not stored");
	assert.equal(ok.fields[0].scaleMinLabel, "Low");
});

test("builtin task templates are real plans in cs and en", () => {
	assert.deepEqual(
		TASK_TEMPLATES.map((tpl) => tpl.id),
		["tpl-task-onboarding", "tpl-task-sprint", "tpl-task-office-move", "tpl-task-marketing", "tpl-task-weekly"],
	);
	for (const raw of TASK_TEMPLATES) {
		assert.ok(raw.category, `${raw.id} category`);
		assert.ok(raw.cs?.name && raw.cs?.content, `${raw.id} cs variant`);
		for (const locale of ["en", "cs"]) {
			const tpl = localizeTaskTemplate(raw, locale);
			const content = planTemplateContent(tpl);
			assert.equal(isValidAnyTemplateContent("task", content), true, `${raw.id} ${locale} content valid`);
			const parsed = parsePlanTemplateContent(content);
			assert.ok(parsed.buckets.length >= 3, `${raw.id} ${locale} buckets`);
			const tasks = parsed.buckets.flatMap((bucket) => bucket.tasks);
			assert.ok(tasks.length >= 5, `${raw.id} ${locale} tasks`);
			// Every label a task references exists in the plan's label list.
			const labelNames = new Set(parsed.labels.map((label) => label.name));
			for (const task of tasks) {
				for (const label of task.labels ?? []) assert.ok(labelNames.has(label), `${raw.id} label ${label}`);
			}
			assert.ok(anyTemplatePreviewLines("task", content).length > 0, `${raw.id} ${locale} preview`);
		}
	}
	const onboarding = findBuiltinTemplate("task", "tpl-task-onboarding", "cs");
	assert.equal(onboarding.name, "Onboarding zaměstnance");
	assert.equal(anyTemplatePreviewLines("task", onboarding.content)[0], "Před nástupem");
});

test("plan template content validation and label pruning", () => {
	assert.equal(parsePlanTemplateContent(""), null);
	assert.equal(parsePlanTemplateContent("[]"), null);
	assert.equal(parsePlanTemplateContent(JSON.stringify({ name: "X", labels: [], buckets: [] })), null, "no buckets");
	const parsed = parsePlanTemplateContent(
		JSON.stringify({
			name: "Plan",
			color: "not-a-color",
			icon: "nope",
			labels: [{ name: "IT", color: "blue" }],
			buckets: [
				{
					name: "To do",
					tasks: [{ title: "Task", priority: "urgent", labels: ["IT", "Ghost"], subtasks: ["Step"] }],
				},
			],
		}),
	);
	assert.equal(parsed.color, "blue", "unknown colour falls back");
	assert.equal(parsed.icon, "board", "unknown icon falls back");
	assert.deepEqual(parsed.buckets[0].tasks[0].labels, ["IT"], "unknown labels dropped");
	assert.deepEqual(parsed.buckets[0].tasks[0].subtasks, ["Step"]);
	const tooMany = {
		name: "Big",
		labels: [],
		buckets: [{ name: "B", tasks: Array.from({ length: 201 }, (_, i) => ({ title: `T${i}` })) }],
	};
	assert.equal(parsePlanTemplateContent(JSON.stringify(tooMany)), null, "task ceiling");
});

test("saving a plan as template keeps open structure, drops finished work", () => {
	const plan = {
		name: "Launch",
		color: "purple",
		icon: "rocket",
		buckets: [
			{ id: "b2", planId: "p1", name: "Doing", position: 1000 },
			{ id: "b1", planId: "p1", name: "To do", position: 0 },
		],
		labels: [{ id: "l1", planId: "p1", name: "Ads", color: "red" }],
	};
	const content = planTemplateContentFromPlan(plan, [
		{ title: "Second", bucketId: "b1", position: 1000, priority: "high", labelIds: ["l1"], subtasks: [{ title: "Sub" }] },
		{ title: "First", bucketId: "b1", position: 0 },
		{ title: "Finished", bucketId: "b1", position: 2000, completed: true },
		{ title: "Elsewhere", bucketId: "other-plan-bucket", position: 0 },
	]);
	assert.deepEqual(
		content.buckets.map((bucket) => bucket.name),
		["To do", "Doing"],
		"bucket order by position",
	);
	assert.deepEqual(
		content.buckets[0].tasks.map((task) => task.title),
		["First", "Second"],
		"open tasks only, board order",
	);
	assert.deepEqual(content.buckets[0].tasks[1].labels, ["Ads"], "labels by name");
	assert.deepEqual(content.buckets[0].tasks[1].subtasks, ["Sub"]);
	assert.equal(isValidAnyTemplateContent("task", JSON.stringify(content)), true, "snapshot is storable");
});

test("template kinds unify files, forms and tasks", () => {
	for (const kind of ["doc", "sheet", "slide", "form", "task"]) assert.equal(isTemplateKind(kind), true, kind);
	assert.equal(isTemplateKind("mail"), false);
	assert.equal(isTemplateKind(null), false);
	const all = builtinTemplates(null, "cs");
	for (const kind of ["doc", "sheet", "slide", "form", "task"]) {
		assert.ok(all.some((tpl) => tpl.kind === kind), `${kind} in the unified gallery`);
	}
	for (const tpl of all) {
		assert.equal(isValidAnyTemplateContent(tpl.kind, tpl.content), true, `${tpl.id} cs content valid`);
		assert.ok(anyTemplatePreviewLines(tpl.kind, tpl.content).length > 0, `${tpl.id} preview`);
	}
	assert.equal(isValidAnyTemplateContent("form", ""), false, "blank form template refused");
	assert.equal(isValidAnyTemplateContent("task", ""), false, "blank plan template refused");
	assert.equal(isValidAnyTemplateContent("doc", ""), true, "blank file start still allowed");
});

test("QA-C: snapshot of a large plan stays within template ceilings", () => {
	const plan = {
		name: "P".repeat(200),
		color: "blue",
		icon: "board",
		buckets: Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, planId: "p1", name: `Bucket ${i} ${"x".repeat(100)}`, position: i })),
		labels: [
			{ id: "l1", planId: "p1", name: "Dup", color: "red" },
			{ id: "l2", planId: "p1", name: "Dup", color: "blue" },
		],
	};
	const tasks = plan.buckets.flatMap((bucket) =>
		Array.from({ length: 20 }, (_, i) => ({ title: `T${i} ${"y".repeat(400)}`, bucketId: bucket.id, position: i, labelIds: ["l2"] })),
	);
	const content = planTemplateContentFromPlan(plan, tasks);
	assert.equal(isValidAnyTemplateContent("task", JSON.stringify(content)), true, "snapshot must be storable");
	assert.ok(content.buckets.length <= 30);
	assert.ok(content.buckets.reduce((sum, bucket) => sum + bucket.tasks.length, 0) <= 200);
	assert.deepEqual(content.buckets[0].tasks[0].labels, ["Dup"]);
});
