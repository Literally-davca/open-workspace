import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { loadFixture } from "./helpers/fixtures.mjs";

const { migrations } = JSON.parse(readFileSync(new URL("../src/lib/migrations/bundle.json", import.meta.url), "utf8"));
const schema = "PRAGMA foreign_keys = OFF;\n" + migrations.flatMap((migration) => migration.statements).join(";\n");

const mocks = {
	"next/server": "export const NextResponse={json:(data,init)=>Response.json(data,init)};",
	"@/db": "export function getDb(){return {}}",
	"@/lib/cloudflare": "export function getEnv(){return globalThis.tplRoute.env}",
	"@/lib/auth/cookies":
		"export async function requireUser(){const u=globalThis.tplRoute.user; if(!u) throw new Error('no'); return u}",
	"@/lib/auth/origin": "export function hasValidSessionMutationOrigin(){return true}",
	"@/lib/i18n/server": "export async function getRequestLocale(){return globalThis.tplRoute.locale ?? 'en'}",
	"@/lib/workspace/modules":
		"export async function isWorkspaceModuleEnabled(){return true} export const WORKSPACE_KIND_MODULE={doc:'docs',sheet:'sheets',slide:'slides',form:'forms',task:'tasks',keep:'keep',chat:'chat'};",
	"@/lib/mailboxes/access": "export async function getMessageWithAccess(){return null}",
	"@/lib/email/draft-access": "export function isOthersDraft(){return false}",
	"@/lib/push/server": "export async function sendPushContent(){}",
};

const templatesRoute = await loadFixture({
	name: "templates-route",
	entryPoint: "src/app/api/workspace/templates/route.ts",
	mocks,
});
const templateItemRoute = await loadFixture({
	name: "templates-item-route",
	entryPoint: "src/app/api/workspace/templates/[id]/route.ts",
	mocks,
});
const formsRoute = await loadFixture({ name: "forms-route", entryPoint: "src/app/api/workspace/forms/route.ts", mocks });
const tasksRoute = await loadFixture({ name: "tasks-route", entryPoint: "src/app/api/workspace/tasks/route.ts", mocks });
const templates = await templatesRoute.import();
const templateItem = await templateItemRoute.import();
const forms = await formsRoute.import();
const tasks = await tasksRoute.import();

let sqlite;
after(() => {
	sqlite?.close();
	delete globalThis.tplRoute;
	for (const fixture of [templatesRoute, templateItemRoute, formsRoute, tasksRoute]) fixture.dispose();
});

/** Minimal D1-shaped wrapper over node:sqlite, like the runtime driver. */
function d1(db) {
	return {
		prepare(sql) {
			let params = [];
			const stmt = {
				bind(...values) {
					params = values;
					return stmt;
				},
				async run() {
					const result = db.prepare(sql).run(...params);
					return { meta: { changes: Number(result.changes) } };
				},
				async first() {
					return db.prepare(sql).get(...params) ?? null;
				},
				async all() {
					return { results: db.prepare(sql).all(...params) };
				},
			};
			return stmt;
		},
	};
}

function setup(userId = "u1", locale = "en") {
	sqlite?.close();
	sqlite = new DatabaseSync(":memory:");
	sqlite.exec(schema);
	sqlite.exec(
		`INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES
		 ('u1', 'u1@example.com', 'One', 'x', 'user', 1), ('u2', 'u2@example.com', 'Two', 'x', 'user', 1)`,
	);
	globalThis.tplRoute = {
		env: { DB: d1(sqlite) },
		user: { id: userId, email: `${userId}@example.com`, name: userId, driveEnabled: true },
		locale,
	};
	return sqlite;
}

const post = (handler, path, body) =>
	handler(
		new Request(`https://workspace.test${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
const get = (handler, path) => handler(new Request(`https://workspace.test${path}`));

test("gallery lists builtin form and task templates with previews, search filters", async () => {
	setup("u1", "cs");
	const formRes = await get(templates.GET, "/api/workspace/templates?kind=form");
	assert.equal(formRes.status, 200);
	const formData = await formRes.json();
	assert.ok(formData.templates.length >= 6);
	const vacation = formData.templates.find((tpl) => tpl.id === "vacation");
	assert.equal(vacation.name, "Žádost o dovolenou");
	assert.equal(vacation.category, "work");
	assert.ok(vacation.preview.length > 0);

	const taskRes = await get(templates.GET, "/api/workspace/templates?kind=task&q=sprint");
	const taskData = await taskRes.json();
	assert.deepEqual(
		taskData.templates.map((tpl) => tpl.id),
		["tpl-task-sprint"],
	);
	assert.ok(taskData.templates[0].preview.includes("Backlog"));
});

test("custom form template: save, share, rename, create form from it, permissions", async () => {
	setup("u1");
	const content = JSON.stringify({
		description: "Internal",
		themeColor: "#2563eb",
		fields: [{ id: "q1", type: "short_text", label: "Team", required: true }],
	});
	const created = await post(templates.POST, "/api/workspace/templates", {
		kind: "form",
		name: "Team intake",
		description: "Ours",
		content,
		isShared: false,
	});
	assert.equal(created.status, 201);
	const { template } = await created.json();
	assert.deepEqual(template.preview, ["Team"]);

	// Invalid content for the kind is refused.
	const invalid = await post(templates.POST, "/api/workspace/templates", {
		kind: "form",
		name: "Broken",
		content: JSON.stringify({ fields: [] }),
	});
	assert.equal(invalid.status, 400);

	// Another user cannot use the private template, nor rename it.
	setupKeepDb("u2");
	const denied = await post(forms.POST, "/api/workspace/forms", { templateId: template.id });
	assert.equal(denied.status, 404);
	const deniedPatch = await templateItem.PATCH(
		new Request(`https://workspace.test/api/workspace/templates/${template.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Hijacked", isShared: true }),
		}),
		{ params: Promise.resolve({ id: template.id }) },
	);
	assert.equal(deniedPatch.status, 404);

	// Owner renames and shares; then the other user can create from it.
	setupKeepDb("u1");
	const patched = await templateItem.PATCH(
		new Request(`https://workspace.test/api/workspace/templates/${template.id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "Team intake v2", description: "Shared now", isShared: true }),
		}),
		{ params: Promise.resolve({ id: template.id }) },
	);
	assert.equal(patched.status, 200);

	setupKeepDb("u2");
	const formRes = await post(forms.POST, "/api/workspace/forms", { templateId: template.id });
	assert.equal(formRes.status, 201);
	const { form } = await formRes.json();
	assert.equal(form.title, "Team intake v2");
	assert.equal(form.themeColor, "#2563eb");
	assert.deepEqual(
		form.fields.map((field) => field.label),
		["Team"],
	);

	// Built-in and unknown template ids.
	const builtin = await post(forms.POST, "/api/workspace/forms", { templateId: "order" });
	assert.equal(builtin.status, 201);
	assert.equal((await builtin.json()).form.title, "Order form");
	const unknown = await post(forms.POST, "/api/workspace/forms", { templateId: "nope" });
	assert.equal(unknown.status, 404);
});

/** Switch the acting user without resetting the database. */
function setupKeepDb(userId) {
	globalThis.tplRoute.user = { id: userId, email: `${userId}@example.com`, name: userId, driveEnabled: true };
}

test("plan from builtin and custom task templates creates buckets, labels and tasks", async () => {
	setup("u1", "cs");
	const res = await post(tasks.POST, "/api/workspace/tasks", {
		createPlanFromTemplate: { templateId: "tpl-task-onboarding" },
	});
	assert.equal(res.status, 201);
	const data = await res.json();
	assert.equal(data.plan.name, "Onboarding");
	assert.ok(data.taskCount >= 10);
	assert.deepEqual(
		data.plan.buckets.map((bucket) => bucket.name),
		["Před nástupem", "První týden", "První měsíc", "Hotovo"],
	);
	assert.deepEqual(
		data.plan.labels.map((label) => label.name),
		["HR", "IT", "Tým"],
	);
	const taskRows = sqlite
		.prepare(
			`SELECT t.title, p.priority, p.label_ids, t.subtasks FROM ep_tasks t
			 JOIN ep_task_planner p ON p.task_id = t.id WHERE p.plan_id = ?`,
		)
		.all(data.plan.id);
	assert.equal(taskRows.length, data.taskCount);
	const access = taskRows.find((row) => row.title === "Vytvořit účty a přístupy");
	assert.equal(access.priority, "high");
	assert.equal(JSON.parse(access.label_ids).length, 1);
	assert.equal(JSON.parse(access.subtasks).length, 4);

	// Custom task template saved through the shared templates API.
	const content = JSON.stringify({
		name: "Release",
		color: "red",
		icon: "rocket",
		labels: [{ name: "QA", color: "amber" }],
		buckets: [{ name: "Ship", tasks: [{ title: "Tag the release", labels: ["QA"] }] }],
	});
	const saved = await post(templates.POST, "/api/workspace/templates", {
		kind: "task",
		name: "Release plan",
		content,
		isShared: true,
	});
	assert.equal(saved.status, 201);
	const { template } = await saved.json();

	setupKeepDb("u2");
	const fromCustom = await post(tasks.POST, "/api/workspace/tasks", {
		createPlanFromTemplate: { templateId: template.id, name: "Release 2.0" },
	});
	assert.equal(fromCustom.status, 201);
	const customData = await fromCustom.json();
	assert.equal(customData.plan.name, "Release 2.0");
	assert.equal(customData.plan.ownerId, "u2");
	assert.equal(customData.taskCount, 1);

	const unknown = await post(tasks.POST, "/api/workspace/tasks", {
		createPlanFromTemplate: { templateId: "tpl-task-nope" },
	});
	assert.equal(unknown.status, 404);
});
