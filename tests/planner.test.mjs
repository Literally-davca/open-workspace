import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-planner-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		u: join(root, "src/lib/workspace/planner-utils.ts"),
		s: join(root, "src/lib/workspace/planner-server.ts"),
	},
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const utils = await import(pathToFileURL(join(dir, "u.mjs")).href);
const server = await import(pathToFileURL(join(dir, "s.mjs")).href);
const {
	applyBoardMove,
	bucketCards,
	canDeletePlannerTask,
	canEditPlannerTask,
	canManagePlan,
	isPlanMember,
	keyboardBoardMove,
	mailTaskTitle,
	mailThreadKey,
	myDaySection,
	planStats,
} = utils;

/* ------------------------------ board moves ------------------------------ */

const cards = () => [
	{ id: "a", bucketId: "todo", position: 0 },
	{ id: "b", bucketId: "todo", position: 1000 },
	{ id: "c", bucketId: "doing", position: 0 },
	{ id: "d", bucketId: "doing", position: 1000 },
];

test("board move across buckets renumbers both columns", () => {
	const changed = applyBoardMove(cards(), "a", "doing", 1);
	const byId = new Map([...cards(), ...changed].map((card) => [card.id, card]));
	assert.deepEqual(
		bucketCards([...byId.values()], "doing").map((card) => card.id),
		["c", "a", "d"],
	);
	assert.deepEqual(
		bucketCards([...byId.values()], "todo").map((card) => [card.id, card.position]),
		[["b", 0]],
	);
	assert.equal(byId.get("a").position, 1000);
});

test("board move within a bucket, clamped index, unknown card", () => {
	const changed = applyBoardMove(cards(), "b", "todo", 0);
	assert.deepEqual(
		changed.map((card) => [card.id, card.position]).sort(),
		[
			["a", 1000],
			["b", 0],
		],
	);
	// Index past the end appends; the card is already last, so nothing changes.
	assert.deepEqual(applyBoardMove(cards(), "b", "todo", 99), []);
	assert.deepEqual(applyBoardMove(cards(), "missing", "todo", 0), []);
});

test("keyboard move: Alt+arrows equivalent left/right/up/down", () => {
	const buckets = [{ id: "todo" }, { id: "doing" }, { id: "done" }];
	const right = keyboardBoardMove(cards(), buckets, "b", "right");
	assert.equal(right.find((card) => card.id === "b").bucketId, "doing");
	// Row is preserved where possible: b was row 1, lands between c and d.
	assert.equal(right.find((card) => card.id === "b").position, 1000);

	const up = keyboardBoardMove(cards(), buckets, "b", "up");
	assert.equal(up.find((card) => card.id === "b").position, 0);
	assert.deepEqual(keyboardBoardMove(cards(), buckets, "a", "left"), []);
	assert.deepEqual(keyboardBoardMove(cards(), buckets, "a", "up"), []);
	const down = keyboardBoardMove(cards(), buckets, "c", "down");
	assert.equal(down.find((card) => card.id === "c").position, 1000);
});

/* --------------------------------- My Day -------------------------------- */

test("My Day sections: overdue, today, assigned to me, deduped", () => {
	const today = "2026-12-17";
	const base = { completed: false, dueDate: null, assigneeId: null, ownerId: "me", myDayDate: null };
	assert.equal(myDaySection({ ...base, dueDate: "2026-12-16" }, "me", today), "overdue");
	assert.equal(myDaySection({ ...base, dueDate: today }, "me", today), "today");
	assert.equal(myDaySection({ ...base, myDayDate: today }, "me", today), "today");
	assert.equal(myDaySection({ ...base, myDayDate: "2026-12-16" }, "me", today), null);
	assert.equal(
		myDaySection({ ...base, ownerId: "ana", assigneeId: "me", dueDate: "2026-12-20" }, "me", today),
		"assigned",
	);
	// Overdue wins over assigned: one section only.
	assert.equal(
		myDaySection({ ...base, ownerId: "ana", assigneeId: "me", dueDate: "2026-12-01" }, "me", today),
		"overdue",
	);
	// Self-assigned and completed work stays out.
	assert.equal(myDaySection({ ...base, assigneeId: "me" }, "me", today), null);
	assert.equal(myDaySection({ ...base, dueDate: today, completed: true }, "me", today), null);
	assert.equal(myDaySection({ ...base, dueDate: "2026-12-18" }, "me", today), null);
});

/* ------------------------------- permissions ------------------------------ */

test("plan members see/edit, outsiders do not; only the owner manages the plan", () => {
	const plan = {
		ownerId: "owner",
		members: [
			{ id: "owner", role: "owner" },
			{ id: "ana", role: "member" },
		],
	};
	assert.equal(isPlanMember(plan, "ana"), true);
	assert.equal(isPlanMember(plan, "bob"), false);
	assert.equal(canManagePlan(plan, "owner"), true);
	assert.equal(canManagePlan(plan, "ana"), false);

	const planTask = { ownerId: "owner", assigneeId: null, planId: "p1" };
	const memberIds = ["owner", "ana"];
	assert.equal(canEditPlannerTask(planTask, "ana", memberIds), true);
	assert.equal(canEditPlannerTask(planTask, "bob", memberIds), false);
	assert.equal(canDeletePlannerTask(planTask, "ana", memberIds), true);
	assert.equal(canDeletePlannerTask(planTask, "bob", memberIds), false);

	const personal = { ownerId: "owner", assigneeId: "ana", planId: null };
	assert.equal(canEditPlannerTask(personal, "ana", []), true);
	assert.equal(canDeletePlannerTask(personal, "ana", []), false);
	assert.equal(canEditPlannerTask(personal, "bob", []), false);
});

/* ---------------------------------- stats --------------------------------- */

test("plan stats: completed/remaining/overdue, by assignee and by label", () => {
	const stats = planStats(
		[
			{ completed: true, dueDate: "2026-12-10", assigneeId: "ana", labelIds: ["l1"] },
			{ completed: false, dueDate: "2026-12-10", assigneeId: "ana", labelIds: ["l1", "l2"] },
			{ completed: false, dueDate: "2026-12-20", assigneeId: null, labelIds: [] },
			{ completed: true, dueDate: null, assigneeId: null, labelIds: ["l2"] },
		],
		"2026-12-17",
	);
	assert.equal(stats.total, 4);
	assert.equal(stats.completed, 2);
	assert.equal(stats.remaining, 2);
	assert.equal(stats.overdue, 1);
	assert.deepEqual(stats.byAssignee[0], { assigneeId: "ana", completed: 1, remaining: 1 });
	assert.deepEqual(
		stats.byLabel.map((slice) => [slice.labelId, slice.completed, slice.remaining]),
		[
			["l1", 1, 1],
			["l2", 1, 1],
		],
	);
});

/* ------------------------------ mail -> task ------------------------------ */

function d1(sqlite) {
	const prepare = (sql) => {
		const statement = {
			values: [],
			bind(...values) {
				statement.values = values;
				return statement;
			},
			async all() {
				return { results: sqlite.prepare(sql).all(...statement.values), success: true, meta: {} };
			},
			async run() {
				const result = sqlite.prepare(sql).run(...statement.values);
				return { results: [], success: true, meta: { changes: result.changes } };
			},
			async first() {
				return sqlite.prepare(sql).get(...statement.values) ?? null;
			},
		};
		return statement;
	};
	return { prepare, async batch(statements) { return Promise.all(statements.map((s) => s.run())); } };
}

function mailDb() {
	const sqlite = new Database(":memory:");
	sqlite.exec(
		"CREATE TABLE messages (id TEXT PRIMARY KEY, subject TEXT, thread_id TEXT, from_addr TEXT, starred INTEGER NOT NULL DEFAULT 0)",
	);
	sqlite.exec(
		"INSERT INTO messages (id, subject, thread_id, from_addr, starred) VALUES ('m1', 'Invoice 42', 'th1', 'ana@example.com', 1), ('m2', 'Re: Invoice 42', 'th1', 'ana@example.com', 1), ('m3', '', NULL, 'bob@example.com', 1)",
	);
	return sqlite;
}

test("flagged mail creates one task per thread, idempotently", async () => {
	const sqlite = mailDb();
	const db = d1(sqlite);

	const first = await server.createTaskFromMail(db, "me", {
		id: "m1",
		subject: "Invoice 42",
		threadId: "th1",
		fromAddr: "ana@example.com",
	});
	assert.equal(first.created, true);

	// Flagging another message of the same thread reuses the task.
	const second = await server.createTaskFromMail(db, "me", {
		id: "m2",
		subject: "Re: Invoice 42",
		threadId: "th1",
		fromAddr: "ana@example.com",
	});
	assert.deepEqual(second, { taskId: first.taskId, created: false });
	assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ep_tasks").get().n, 1);

	const task = sqlite.prepare("SELECT title, source_url, starred FROM ep_tasks WHERE id = ?").get(first.taskId);
	assert.equal(task.title, "Invoice 42");
	assert.equal(task.source_url, "/inbox/m1");
	assert.equal(task.starred, 1);

	// Another user flagging the same thread gets their own task.
	const other = await server.createTaskFromMail(db, "ana", { id: "m1", subject: "Invoice 42", threadId: "th1" });
	assert.equal(other.created, true);
	assert.notEqual(other.taskId, first.taskId);

	// No subject falls back; no thread keys on the message itself.
	const fallback = await server.createTaskFromMail(db, "me", { id: "m3", subject: "", threadId: null });
	assert.equal(
		sqlite.prepare("SELECT title FROM ep_tasks WHERE id = ?").get(fallback.taskId).title,
		server.MAIL_TASK_FALLBACK_TITLE,
	);
	assert.equal(mailThreadKey(null, "m3"), "message:m3");
	assert.equal(mailThreadKey("th1", "m1"), "thread:th1");
	assert.equal(mailTaskTitle("  A   B  ", "x"), "A B");
});

test("star hook creates tasks for newly starred threads only once", async () => {
	const sqlite = mailDb();
	const db = d1(sqlite);
	const first = await server.createTasksFromStarredMessages(db, "me", ["m1", "m2", "m3"]);
	assert.deepEqual(first, { created: 2, reused: 1 });
	const again = await server.createTasksFromStarredMessages(db, "me", ["m1", "m2"]);
	assert.deepEqual(again, { created: 0, reused: 2 });
	assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ep_tasks WHERE user_id = 'me'").get().n, 2);
});

test("completing a flagged-mail task unstars the whole thread", async () => {
	const sqlite = mailDb();
	const db = d1(sqlite);
	const { taskId } = await server.createTaskFromMail(db, "me", {
		id: "m1",
		subject: "Invoice 42",
		threadId: "th1",
	});
	assert.equal(await server.unstarMailForCompletedTask(db, taskId), true);
	assert.deepEqual(
		sqlite.prepare("SELECT id, starred FROM messages ORDER BY id").all(),
		[
			{ id: "m1", starred: 0 },
			{ id: "m2", starred: 0 },
			{ id: "m3", starred: 1 },
		],
	);
	assert.equal(await server.unstarMailForCompletedTask(db, "no-such-task"), false);
});

test("a deleted mail task is recreated on the next flag", async () => {
	const sqlite = mailDb();
	const db = d1(sqlite);
	const first = await server.createTaskFromMail(db, "me", { id: "m1", subject: "Invoice 42", threadId: "th1" });
	sqlite.prepare("DELETE FROM ep_tasks WHERE id = ?").run(first.taskId);
	const recreated = await server.createTaskFromMail(db, "me", { id: "m2", subject: "Re: Invoice 42", threadId: "th1" });
	assert.equal(recreated.created, true);
	assert.notEqual(recreated.taskId, first.taskId);
});

/* -------------------------------- migrations ------------------------------- */

test("planner migration exists in all dialects, journals and bundles", () => {
	const dialects = [
		{ dir: "drizzle/migrations", file: "0127_ep_task_planner.sql", bundle: "src/lib/migrations/bundle.json" },
		{ dir: "drizzle/migrations-pg", file: "0051_ep_task_planner.sql", bundle: "src/lib/migrations/bundle-postgres.json" },
		{ dir: "drizzle/migrations-mysql", file: "0051_ep_task_planner.sql", bundle: "src/lib/migrations/bundle-mysql.json" },
	];
	const tables = [
		"ep_task_plans",
		"ep_task_plan_members",
		"ep_task_buckets",
		"ep_task_labels",
		"ep_task_planner",
		"ep_task_my_day",
		"ep_task_mail_links",
	];
	for (const { dir: migrationDir, file, bundle } of dialects) {
		const sql = readFileSync(join(root, migrationDir, file), "utf8");
		for (const table of tables) assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${file}: ${table}`);
		const journal = JSON.parse(readFileSync(join(root, migrationDir, "meta/_journal.json"), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === file.replace(".sql", "")), `${migrationDir} journal`);
		const bundled = JSON.parse(readFileSync(join(root, bundle), "utf8")).migrations;
		const migration = bundled.find((item) => item.name === file);
		assert.ok(migration, `${bundle} contains ${file}`);
		assert.equal(migration.statements.length, tables.length + 5, `${file} statement count`);
	}
});

test("planner DDL applies cleanly on SQLite and is idempotent", async () => {
	const sqlite = new Database(":memory:");
	const db = d1(sqlite);
	await server.ensurePlannerTables(db);
	await server.ensurePlannerTables(db);
	const names = sqlite
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ep_task%' ORDER BY name")
		.all()
		.map((row) => row.name);
	assert.deepEqual(names, [
		"ep_task_buckets",
		"ep_task_labels",
		"ep_task_mail_links",
		"ep_task_my_day",
		"ep_task_plan_members",
		"ep_task_planner",
		"ep_task_plans",
	]);
});
