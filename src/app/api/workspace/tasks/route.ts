import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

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
				source_url TEXT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createTaskSchema = z.object({
	title: z.string().trim().min(1).max(300),
	notes: z.string().max(4000).optional(),
	listName: z.string().trim().min(1).max(80).optional(),
	dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
	sourceUrl: z.string().max(500).nullable().optional(),
});

const updateTaskSchema = z.object({
	id: z.string().min(1),
	title: z.string().trim().min(1).max(300).optional(),
	notes: z.string().max(4000).optional(),
	dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
	completed: z.boolean().optional(),
});

export async function GET(request: Request) {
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
	await ensureTasksTable(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT id, list_name, title, notes, due_date, completed, source_url, created_at, updated_at
			 FROM ep_tasks
			 WHERE user_id = ?
			 ORDER BY completed ASC, due_date ASC, updated_at DESC
			 LIMIT 250`,
		)
		.bind(user.id)
		.all<{
			id: string;
			list_name: string;
			title: string;
			notes: string;
			due_date: string | null;
			completed: number;
			source_url: string | null;
			created_at: number;
			updated_at: number;
		}>();

	const tasks = (results ?? []).map((r) => ({
		id: r.id,
		listName: r.list_name,
		title: r.title,
		notes: r.notes,
		dueDate: r.due_date,
		completed: Boolean(r.completed),
		sourceUrl: r.source_url,
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	}));

	return NextResponse.json({ tasks }, { headers: { "Cache-Control": "no-store" } });
}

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
	await ensureTasksTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createTaskSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid task payload" }, { status: 400 });
	}

	const id = newId("tsk");
	const now = Date.now();
	const listName = parsed.data.listName ?? "My Tasks";
	await env.DB
		.prepare(
			`INSERT INTO ep_tasks (id, user_id, list_name, title, notes, due_date, completed, source_url, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
		)
		.bind(
			id,
			user.id,
			listName,
			parsed.data.title,
			parsed.data.notes ?? "",
			parsed.data.dueDate ?? null,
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
				sourceUrl: parsed.data.sourceUrl ?? null,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function PUT(request: Request) {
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
		.prepare(`SELECT id, title, notes, due_date, completed FROM ep_tasks WHERE id = ? AND user_id = ? LIMIT 1`)
		.bind(parsed.data.id, user.id)
		.first<{ id: string; title: string; notes: string; due_date: string | null; completed: number }>();
	if (!existing) {
		return NextResponse.json({ error: "Task not found" }, { status: 404 });
	}

	const now = Date.now();
	await env.DB
		.prepare(
			`UPDATE ep_tasks
			 SET title = ?, notes = ?, due_date = ?, completed = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
		)
		.bind(
			parsed.data.title ?? existing.title,
			parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
			parsed.data.dueDate !== undefined ? parsed.data.dueDate : existing.due_date,
			parsed.data.completed !== undefined ? (parsed.data.completed ? 1 : 0) : existing.completed,
			now,
			parsed.data.id,
			user.id,
		)
		.run();

	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request) {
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
	await ensureTasksTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_tasks WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	return NextResponse.json({ ok: true });
}
