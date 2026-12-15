import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const DEFAULT_LIST = "My Tasks";
/** Per-user ceilings so one account cannot grow the tables without bound. */
const MAX_TASKS_PER_USER = 10_000;
const MAX_LISTS_PER_USER = 100;

/** A real calendar date in YYYY-MM-DD form (the regex alone accepts 2026-02-30). */
function isValidDueDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Where a task links back to: an in-app path or an https URL. Anything else
 * (javascript:, data:, protocol-relative //host, backslash tricks) would be
 * rendered as a link href.
 */
function isValidSourceUrl(value: string): boolean {
	if (!value || /[\s\\]/.test(value) || [...value].some((char) => char.charCodeAt(0) < 0x20)) return false;
	if (value.startsWith("/")) return !value.startsWith("//");
	try {
		return new URL(value).protocol === "https:";
	} catch {
		return false;
	}
}

const dueDateSchema = z.string().refine(isValidDueDate, "Invalid due date").nullable().optional();
const sourceUrlSchema = z.string().max(500).refine(isValidSourceUrl, "Invalid source URL").nullable().optional();

async function ensureTasksTable(db: D1Database) {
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
	// Lists live in their own table so an empty list survives a reload; tasks
	// still carry list_name, so lists that only exist on tasks keep working.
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
	// Safe additive migrations for existing installations (same pattern as
	// ep_keep_notes): adding a column that already exists errors, which is
	// expected and ignored. `subtasks` is nullable JSON text without a
	// default so the DDL stays valid on SQLite, Postgres and MySQL alike.
	for (const ddl of [
		`ALTER TABLE ep_tasks ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE ep_tasks ADD COLUMN subtasks TEXT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
}

const subtaskSchema = z.object({
	id: z.string().min(1).max(64),
	title: z.string().trim().min(1).max(300),
	done: z.boolean(),
});

type Subtask = z.infer<typeof subtaskSchema>;

function parseSubtasks(raw: string | null | undefined): Subtask[] {
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.flatMap((item) => {
			const result = subtaskSchema.safeParse(item);
			return result.success ? [result.data] : [];
		});
	} catch {
		return [];
	}
}

const createTaskSchema = z.object({
	title: z.string().trim().min(1).max(300),
	notes: z.string().max(4000).optional(),
	listName: z.string().trim().min(1).max(80).optional(),
	dueDate: dueDateSchema,
	starred: z.boolean().optional(),
	subtasks: z.array(subtaskSchema).max(100).optional(),
	sourceUrl: sourceUrlSchema,
});

// Creating a list is a POST without a task title: { createList: "Name" }.
const createListSchema = z.object({
	createList: z.string().trim().min(1).max(80),
});

const updateTaskSchema = z.object({
	id: z.string().min(1),
	title: z.string().trim().min(1).max(300).optional(),
	notes: z.string().max(4000).optional(),
	listName: z.string().trim().min(1).max(80).optional(),
	dueDate: dueDateSchema,
	completed: z.boolean().optional(),
	starred: z.boolean().optional(),
	subtasks: z.array(subtaskSchema).max(100).optional(),
});

type TaskRow = {
	id: string;
	list_name: string;
	title: string;
	notes: string;
	due_date: string | null;
	completed: number;
	starred: number | null;
	subtasks: string | null;
	source_url: string | null;
	created_at: number;
	updated_at: number;
};

function serializeTask(r: TaskRow) {
	return {
		id: r.id,
		listName: r.list_name,
		title: r.title,
		notes: r.notes,
		dueDate: r.due_date,
		completed: Boolean(r.completed),
		starred: Boolean(r.starred),
		subtasks: parseSubtasks(r.subtasks),
		sourceUrl: r.source_url,
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	};
}

async function requireTasksUser(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) {
		return { env, user: null, error: NextResponse.json({ error: "Tasks module is disabled" }, { status: 403 }) };
	}
	try {
		const user = await requireUser(env, request);
		return { env, user, error: null };
	} catch {
		return { env, user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function GET(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	const { env } = auth;
	const user = auth.user!;
	await ensureTasksTable(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, created_at, updated_at
			 FROM ep_tasks
			 WHERE user_id = ?
			 ORDER BY completed ASC, due_date ASC, updated_at DESC
			 LIMIT 250`,
		)
		.bind(user.id)
		.all<TaskRow>();

	const tasks = (results ?? []).map(serializeTask);

	const { results: listRows } = await env.DB
		.prepare(`SELECT name FROM ep_task_lists WHERE user_id = ? ORDER BY created_at ASC LIMIT 100`)
		.bind(user.id)
		.all<{ name: string }>();
	const lists = [DEFAULT_LIST];
	for (const name of [...(listRows ?? []).map((r) => r.name), ...tasks.map((t) => t.listName)]) {
		if (name && !lists.includes(name)) lists.push(name);
	}

	return NextResponse.json({ tasks, lists }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTasksTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const listParsed = createListSchema.safeParse(rawBody);
	if (listParsed.success) {
		const name = listParsed.data.createList;
		const existing = await env.DB
			.prepare(`SELECT id FROM ep_task_lists WHERE user_id = ? AND name = ? LIMIT 1`)
			.bind(user.id, name)
			.first<{ id: string }>();
		if (!existing) {
			const countRow = await env.DB
				.prepare(`SELECT COUNT(*) AS total FROM ep_task_lists WHERE user_id = ?`)
				.bind(user.id)
				.first<{ total: number }>();
			if (Number(countRow?.total ?? 0) >= MAX_LISTS_PER_USER) {
				return NextResponse.json({ error: "Too many task lists" }, { status: 409 });
			}
			await env.DB
				.prepare(`INSERT INTO ep_task_lists (id, user_id, name, created_at) VALUES (?, ?, ?, ?)`)
				.bind(newId("lst"), user.id, name, Date.now())
				.run();
		}
		return NextResponse.json({ list: { name } }, { status: existing ? 200 : 201 });
	}

	const parsed = createTaskSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid task payload" }, { status: 400 });
	}

	const taskCountRow = await env.DB
		.prepare(`SELECT COUNT(*) AS total FROM ep_tasks WHERE user_id = ?`)
		.bind(user.id)
		.first<{ total: number }>();
	if (Number(taskCountRow?.total ?? 0) >= MAX_TASKS_PER_USER) {
		return NextResponse.json({ error: "Too many tasks" }, { status: 409 });
	}

	const id = newId("tsk");
	const now = Date.now();
	const listName = parsed.data.listName ?? DEFAULT_LIST;
	const subtasks = parsed.data.subtasks ?? [];
	await env.DB
		.prepare(
			`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			user.id,
			listName,
			parsed.data.title,
			parsed.data.notes ?? "",
			parsed.data.dueDate ?? null,
			parsed.data.starred ? 1 : 0,
			JSON.stringify(subtasks),
			parsed.data.sourceUrl ?? null,
			now,
			now,
		)
		.run();

	return NextResponse.json(
		{
			task: {
				id,
				listName,
				title: parsed.data.title,
				notes: parsed.data.notes ?? "",
				dueDate: parsed.data.dueDate ?? null,
				completed: false,
				starred: Boolean(parsed.data.starred),
				subtasks,
				sourceUrl: parsed.data.sourceUrl ?? null,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function PUT(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTasksTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateTaskSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid task update" }, { status: 400 });
	}

	const existing = await env.DB
		.prepare(
			`SELECT id, list_name, title, notes, due_date, completed, starred, subtasks, source_url, created_at, updated_at
			 FROM ep_tasks WHERE id = ? AND user_id = ? LIMIT 1`,
		)
		.bind(parsed.data.id, user.id)
		.first<TaskRow>();
	if (!existing) {
		return NextResponse.json({ error: "Task not found" }, { status: 404 });
	}

	const now = Date.now();
	await env.DB
		.prepare(
			`UPDATE ep_tasks
			 SET title = ?, notes = ?, list_name = ?, due_date = ?, completed = ?, starred = ?, subtasks = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
		)
		.bind(
			parsed.data.title ?? existing.title,
			parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
			parsed.data.listName ?? existing.list_name,
			parsed.data.dueDate !== undefined ? parsed.data.dueDate : existing.due_date,
			parsed.data.completed !== undefined ? (parsed.data.completed ? 1 : 0) : existing.completed,
			parsed.data.starred !== undefined ? (parsed.data.starred ? 1 : 0) : (existing.starred ?? 0),
			parsed.data.subtasks !== undefined ? JSON.stringify(parsed.data.subtasks) : existing.subtasks,
			now,
			parsed.data.id,
			user.id,
		)
		.run();

	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request) {
	const auth = await requireTasksUser(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { env } = auth;
	const user = auth.user!;
	await ensureTasksTable(env.DB);
	const params = new URL(request.url).searchParams;

	// ?list=Name removes an (empty) list; tasks in it are never deleted, so a
	// list that still has tasks is refused instead of silently reappearing.
	const listName = params.get("list")?.trim();
	if (listName) {
		if (listName === DEFAULT_LIST) {
			return NextResponse.json({ error: "The default list cannot be deleted" }, { status: 400 });
		}
		const remaining = await env.DB
			.prepare(`SELECT id FROM ep_tasks WHERE user_id = ? AND list_name = ? LIMIT 1`)
			.bind(user.id, listName)
			.first<{ id: string }>();
		if (remaining) {
			return NextResponse.json({ error: "List still has tasks" }, { status: 409 });
		}
		await env.DB.prepare(`DELETE FROM ep_task_lists WHERE user_id = ? AND name = ?`).bind(user.id, listName).run();
		return NextResponse.json({ ok: true });
	}

	const id = params.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_tasks WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	return NextResponse.json({ ok: true });
}
