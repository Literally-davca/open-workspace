import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

async function ensureMailTemplatesTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_mail_templates (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				name TEXT NOT NULL,
				subject TEXT NOT NULL DEFAULT '',
				body_html TEXT NOT NULL DEFAULT '',
				is_shared INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createSchema = z.object({
	name: z.string().trim().min(1).max(120),
	subject: z.string().max(300).optional(),
	bodyHtml: z.string().max(50_000).optional(),
	isShared: z.boolean().optional(),
});

const updateSchema = z.object({
	id: z.string().min(1),
	name: z.string().trim().min(1).max(120).optional(),
	subject: z.string().max(300).optional(),
	bodyHtml: z.string().max(50_000).optional(),
	isShared: z.boolean().optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureMailTemplatesTable(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT id, user_id, name, subject, body_html, is_shared, updated_at
			 FROM ep_mail_templates
			 WHERE user_id = ? OR is_shared = 1
			 ORDER BY updated_at DESC
			 LIMIT 100`,
		)
		.bind(user.id)
		.all<{ id: string; user_id: string; name: string; subject: string; body_html: string; is_shared: number; updated_at: number }>();

	return NextResponse.json(
		{
			templates: (results ?? []).map((r) => ({
				id: r.id,
				name: r.name,
				subject: r.subject,
				bodyHtml: r.body_html,
				isShared: Boolean(r.is_shared),
				canEdit: r.user_id === user.id,
				updatedAt: Number(r.updated_at),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureMailTemplatesTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid template" }, { status: 400 });

	const id = newId("mtpl");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_mail_templates (id, user_id, name, subject, body_html, is_shared, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(id, user.id, parsed.data.name, parsed.data.subject ?? "", parsed.data.bodyHtml ?? "", parsed.data.isShared ? 1 : 0, now, now)
		.run();

	return NextResponse.json({ template: { id, ...parsed.data, updatedAt: now } }, { status: 201 });
}

export async function PUT(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureMailTemplatesTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid update" }, { status: 400 });

	const existing = await env.DB
		.prepare(`SELECT id, name, subject, body_html, is_shared FROM ep_mail_templates WHERE id = ? AND user_id = ? LIMIT 1`)
		.bind(parsed.data.id, user.id)
		.first<{ id: string; name: string; subject: string; body_html: string; is_shared: number }>();
	if (!existing) return NextResponse.json({ error: "Template not found" }, { status: 404 });

	const now = Date.now();
	await env.DB
		.prepare(`UPDATE ep_mail_templates SET name = ?, subject = ?, body_html = ?, is_shared = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
		.bind(
			parsed.data.name ?? existing.name,
			parsed.data.subject ?? existing.subject,
			parsed.data.bodyHtml ?? existing.body_html,
			parsed.data.isShared !== undefined ? (parsed.data.isShared ? 1 : 0) : existing.is_shared,
			now,
			parsed.data.id,
			user.id,
		)
		.run();
	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureMailTemplatesTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_mail_templates WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	return NextResponse.json({ ok: true });
}
