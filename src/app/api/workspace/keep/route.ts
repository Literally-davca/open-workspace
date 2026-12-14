import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

async function ensureKeepTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_keep_notes (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				title TEXT NOT NULL DEFAULT '',
				content TEXT NOT NULL DEFAULT '',
				color TEXT NOT NULL DEFAULT 'default',
				pinned INTEGER NOT NULL DEFAULT 0,
				archived INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createNoteSchema = z.object({
	title: z.string().max(200).optional(),
	content: z.string().max(20_000).optional(),
	color: z.enum(["default", "yellow", "blue", "green", "pink", "purple"]).optional(),
	pinned: z.boolean().optional(),
});

const updateNoteSchema = z.object({
	id: z.string().min(1),
	title: z.string().max(200).optional(),
	content: z.string().max(20_000).optional(),
	color: z.enum(["default", "yellow", "blue", "green", "pink", "purple"]).optional(),
	pinned: z.boolean().optional(),
	archived: z.boolean().optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureKeepTable(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT id, title, content, color, pinned, archived, created_at, updated_at
			 FROM ep_keep_notes
			 WHERE user_id = ? AND archived = 0
			 ORDER BY pinned DESC, updated_at DESC
			 LIMIT 200`,
		)
		.bind(user.id)
		.all<{
			id: string;
			title: string;
			content: string;
			color: string;
			pinned: number;
			archived: number;
			created_at: number;
			updated_at: number;
		}>();

	const notes = (results ?? []).map((r) => ({
		id: r.id,
		title: r.title,
		content: r.content,
		color: r.color,
		pinned: Boolean(r.pinned),
		archived: Boolean(r.archived),
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	}));

	return NextResponse.json({ notes }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureKeepTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createNoteSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid note payload" }, { status: 400 });
	}

	const id = newId("kn");
	const now = Date.now();
	const title = parsed.data.title?.trim() ?? "";
	const content = parsed.data.content?.trim() ?? "";
	if (!title && !content) {
		return NextResponse.json({ error: "Title or content is required" }, { status: 400 });
	}

	await env.DB
		.prepare(
			`INSERT INTO ep_keep_notes (id, user_id, title, content, color, pinned, archived, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
		)
		.bind(id, user.id, title, content, parsed.data.color ?? "default", parsed.data.pinned ? 1 : 0, now, now)
		.run();

	return NextResponse.json(
		{
			note: {
				id,
				title,
				content,
				color: parsed.data.color ?? "default",
				pinned: Boolean(parsed.data.pinned),
				archived: false,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureKeepTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateNoteSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid note update" }, { status: 400 });
	}

	const existing = await env.DB
		.prepare(`SELECT id, title, content, color, pinned, archived FROM ep_keep_notes WHERE id = ? AND user_id = ? LIMIT 1`)
		.bind(parsed.data.id, user.id)
		.first<{ id: string; title: string; content: string; color: string; pinned: number; archived: number }>();
	if (!existing) {
		return NextResponse.json({ error: "Note not found" }, { status: 404 });
	}

	const now = Date.now();
	await env.DB
		.prepare(
			`UPDATE ep_keep_notes
			 SET title = ?, content = ?, color = ?, pinned = ?, archived = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
		)
		.bind(
			parsed.data.title !== undefined ? parsed.data.title : existing.title,
			parsed.data.content !== undefined ? parsed.data.content : existing.content,
			parsed.data.color ?? existing.color,
			parsed.data.pinned !== undefined ? (parsed.data.pinned ? 1 : 0) : existing.pinned,
			parsed.data.archived !== undefined ? (parsed.data.archived ? 1 : 0) : existing.archived,
			now,
			parsed.data.id,
			user.id,
		)
		.run();

	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureKeepTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_keep_notes WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	return NextResponse.json({ ok: true });
}
