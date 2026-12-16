import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canCommentDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

type Params = { params: Promise<{ id: string }> };

async function ensureActivityTables(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_comments (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				author_name TEXT NOT NULL,
				body TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_activity (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				actor_name TEXT NOT NULL,
				action TEXT NOT NULL,
				detail TEXT NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const commentSchema = z.object({
	body: z.string().trim().min(1).max(4000),
});

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });
	const role = await getDriveRole(db, user.id, item);
	if (!role) return NextResponse.json({ error: "Item not found" }, { status: 404 });

	await ensureActivityTables(env.DB);
	const [{ results: commentRows }, { results: activityRows }] = await Promise.all([
		env.DB
			.prepare(`SELECT id, user_id, author_name, body, created_at FROM ep_drive_comments WHERE item_id = ? ORDER BY created_at DESC LIMIT 100`)
			.bind(id)
			.all<{ id: string; user_id: string; author_name: string; body: string; created_at: number }>(),
		env.DB
			.prepare(`SELECT id, user_id, actor_name, action, detail, created_at FROM ep_drive_activity WHERE item_id = ? ORDER BY created_at DESC LIMIT 100`)
			.bind(id)
			.all<{ id: string; user_id: string; actor_name: string; action: string; detail: string; created_at: number }>(),
	]);

	return NextResponse.json(
		{
			comments: (commentRows ?? []).map((c) => ({
				id: c.id,
				userId: c.user_id,
				authorName: c.author_name,
				body: c.body,
				canDelete: c.user_id === user.id,
				createdAt: Number(c.created_at),
			})),
			activity: (activityRows ?? []).map((a) => ({
				id: a.id,
				userId: a.user_id,
				actorName: a.actor_name,
				action: a.action,
				detail: a.detail,
				createdAt: Number(a.created_at),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const role = await getDriveRole(db, user.id, item);
	if (!role) return NextResponse.json({ error: "Item not found" }, { status: 404 });
	if (!canCommentDrive(role)) {
		return NextResponse.json({ error: "Viewers cannot comment on this item" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = commentSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Comment body is required" }, { status: 400 });
	}

	await ensureActivityTables(env.DB);
	const commentId = newId("dcm");
	const actId = newId("dac");
	const now = Date.now();
	const authorName = user.name || user.email;

	await env.DB
		.prepare(`INSERT INTO ep_drive_comments (id, item_id, user_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
		.bind(commentId, id, user.id, authorName, parsed.data.body, now)
		.run();
	await env.DB
		.prepare(`INSERT INTO ep_drive_activity (id, item_id, user_id, actor_name, action, detail, created_at) VALUES (?, ?, ?, ?, 'commented', ?, ?)`)
		.bind(actId, id, user.id, authorName, parsed.data.body.slice(0, 120), now)
		.run();

	return NextResponse.json(
		{
			comment: {
				id: commentId,
				userId: user.id,
				authorName,
				body: parsed.data.body,
				canDelete: true,
				createdAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { id } = await params;
	const commentId = new URL(request.url).searchParams.get("commentId")?.trim();
	if (!commentId) return NextResponse.json({ error: "commentId is required" }, { status: 400 });

	await ensureActivityTables(env.DB);
	await env.DB
		.prepare(`DELETE FROM ep_drive_comments WHERE id = ? AND item_id = ? AND user_id = ?`)
		.bind(commentId, id, user.id)
		.run();
	return NextResponse.json({ ok: true });
}
