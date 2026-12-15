import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/** The same per-user ceilings as the Tasks API itself. */
const MAX_TASKS_PER_USER = 10_000;
const MAX_LISTS_PER_USER = 100;
/** Bounds for one request; the client sends larger exports in batches. */
const MAX_LISTS_PER_REQUEST = 100;
const MAX_TASKS_PER_REQUEST = 500;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** A real calendar date in YYYY-MM-DD form (the regex alone accepts 2026-02-30). */
function isValidDueDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Mirrors the table setup of /api/workspace/tasks, which does not export it:
// an import can be the first thing that touches Tasks on an installation.
async function ensureTasksTables(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_tasks (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				list_name TEXT NOT NULL DEFAULT 'My Tasks',
				title TEXT NOT NULL,
				notes TEXT NOT NULL DEFAULT '',
				due_date TEXT,
				completed INTEGER NOT NULL DEFAULT 0,
				starred INTEGER NOT NULL DEFAULT 0,
				subtasks TEXT,
				source_url TEXT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_task_lists (
				id VARCHAR(64) PRIMARY KEY,
				user_id VARCHAR(191) NOT NULL,
				name VARCHAR(80) NOT NULL,
				created_at BIGINT NOT NULL,
				UNIQUE (user_id, name)
			)`,
		)
		.run();
	// Safe additive migrations for existing installations.
	for (const ddl of [
		`ALTER TABLE ep_tasks ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE ep_tasks ADD COLUMN subtasks TEXT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
}

// The same field limits as the Tasks API itself. Google Tasks has no star in
// its export, so imported tasks are never starred; completion is kept.
const taskSchema = z.object({
	title: z.string().trim().min(1).max(300),
	notes: z.string().max(4000).default(""),
	completed: z.boolean().default(false),
	dueDate: z.string().refine(isValidDueDate, "Invalid due date").nullable().default(null),
	subtasks: z
		.array(z.object({ title: z.string().trim().min(1).max(300), done: z.boolean().default(false) }))
		.max(100)
		.default([]),
});

const importSchema = z
	.object({
		lists: z
			.array(z.object({ name: z.string().trim().min(1).max(80), tasks: z.array(taskSchema).max(MAX_TASKS_PER_REQUEST) }))
			.min(1)
			.max(MAX_LISTS_PER_REQUEST),
	})
	.refine((body) => body.lists.reduce((total, list) => total + list.tasks.length, 0) <= MAX_TASKS_PER_REQUEST, "Too many tasks in one request");

/**
 * Imports Google Tasks lists parsed in the browser from a Takeout export into
 * the signed-in user's own Tasks. Lists are created as needed (empty ones
 * too); a task with the same list, title and due date as one already stored
 * is skipped, so re-running an import adds nothing twice. Tasks past the
 * per-user ceilings are counted as skipped instead of failing the batch.
 * `lists` in the response counts the lists this request created.
 */
export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) {
		return NextResponse.json({ error: "Tasks module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	await ensureTasksTables(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, MAX_BODY_BYTES);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = importSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid import payload" }, { status: 400 });
	}

	const now = Date.now();
	const taskCountRow = await env.DB
		.prepare(`SELECT COUNT(*) AS total FROM ep_tasks WHERE user_id = ?`)
		.bind(user.id)
		.first<{ total: number }>();
	let taskTotal = Number(taskCountRow?.total ?? 0);
	const listCountRow = await env.DB
		.prepare(`SELECT COUNT(*) AS total FROM ep_task_lists WHERE user_id = ?`)
		.bind(user.id)
		.first<{ total: number }>();
	let listTotal = Number(listCountRow?.total ?? 0);

	let imported = 0;
	let skipped = 0;
	let listsCreated = 0;
	for (const list of parsed.data.lists) {
		const existingList = await env.DB
			.prepare(`SELECT id FROM ep_task_lists WHERE user_id = ? AND name = ? LIMIT 1`)
			.bind(user.id, list.name)
			.first<{ id: string }>();
		if (!existingList) {
			if (listTotal >= MAX_LISTS_PER_USER) {
				// No room for this list; its tasks have nowhere to go.
				skipped += list.tasks.length;
				continue;
			}
			await env.DB
				.prepare(`INSERT INTO ep_task_lists (id, user_id, name, created_at) VALUES (?, ?, ?, ?)`)
				.bind(newId("lst"), user.id, list.name, now)
				.run();
			listTotal += 1;
			listsCreated += 1;
		}
		for (const task of list.tasks) {
			if (taskTotal >= MAX_TASKS_PER_USER) {
				skipped += 1;
				continue;
			}
			const existing = task.dueDate
				? await env.DB
						.prepare(`SELECT id FROM ep_tasks WHERE user_id = ? AND list_name = ? AND title = ? AND due_date = ? LIMIT 1`)
						.bind(user.id, list.name, task.title, task.dueDate)
						.first<{ id: string }>()
				: await env.DB
						.prepare(`SELECT id FROM ep_tasks WHERE user_id = ? AND list_name = ? AND title = ? AND due_date IS NULL LIMIT 1`)
						.bind(user.id, list.name, task.title)
						.first<{ id: string }>();
			if (existing) {
				skipped += 1;
				continue;
			}
			const subtasks = task.subtasks.map((subtask) => ({ id: newId("sub"), title: subtask.title, done: subtask.done }));
			await env.DB
				.prepare(
					`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
				)
				.bind(newId("tsk"), user.id, list.name, task.title, task.notes, task.dueDate, task.completed ? 1 : 0, JSON.stringify(subtasks), now, now)
				.run();
			taskTotal += 1;
			imported += 1;
		}
	}

	return NextResponse.json({ imported, skipped, lists: listsCreated });
}
