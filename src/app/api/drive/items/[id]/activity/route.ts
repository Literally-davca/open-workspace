import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { ensureReviewTables, getItemPeople, notifyPeople, resolveMentions } from "@/lib/drive/review";
import { canCommentDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { anchorLabel, sanitizeAnchor, type CommentAnchor } from "@/lib/workspace/doc-review";

type Params = { params: Promise<{ id: string }> };

async function ensureActivityTables(db: D1Database) {
	await ensureReviewTables(db);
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

const anchorSchema = z.unknown().optional();

const commentSchema = z.object({
	body: z.string().trim().min(1).max(4000),
	/** Reply target: any comment in the thread; stored against the thread root. */
	parentId: z.string().min(1).max(128).optional(),
	anchor: anchorSchema,
});

const patchSchema = z.object({
	commentId: z.string().min(1).max(128),
	resolved: z.boolean().optional(),
	body: z.string().trim().min(1).max(4000).optional(),
});

type CommentRow = {
	id: string;
	user_id: string;
	author_name: string;
	body: string;
	created_at: number;
	parent_id: string | null;
	anchor: string | null;
	mentions: string | null;
	resolved_at: number | null;
};

function parseStoredAnchor(raw: string | null): CommentAnchor | null {
	if (!raw) return null;
	try {
		return sanitizeAnchor(JSON.parse(raw));
	} catch {
		return null;
	}
}

function parseStoredMentions(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

function toCommentDto(row: CommentRow, userId: string) {
	return {
		id: row.id,
		userId: row.user_id,
		authorName: row.author_name,
		body: row.body,
		canDelete: row.user_id === userId,
		createdAt: Number(row.created_at),
		parentId: row.parent_id,
		anchor: parseStoredAnchor(row.anchor),
		mentions: parseStoredMentions(row.mentions),
		resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
	};
}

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
	const [{ results: commentRows }, { results: activityRows }, people] = await Promise.all([
		env.DB
			.prepare(
				`SELECT id, user_id, author_name, body, created_at, parent_id, anchor, mentions, resolved_at
				 FROM ep_drive_comments WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 500`,
			)
			.bind(id)
			.all<CommentRow>(),
		env.DB
			.prepare(`SELECT id, user_id, actor_name, action, detail, created_at FROM ep_drive_activity WHERE item_id = ? ORDER BY created_at DESC LIMIT 100`)
			.bind(id)
			.all<{ id: string; user_id: string; actor_name: string; action: string; detail: string; created_at: number }>(),
		getItemPeople(db, item),
	]);

	// Newest 500, presented chronologically. A reply in that window may point
	// at an older root outside it; fetch those roots so threads stay intact.
	const newest = [...(commentRows ?? [])].reverse();
	const presentIds = new Set(newest.map((row) => row.id));
	const missingRootIds = [...new Set(newest.map((row) => row.parent_id).filter((parentId): parentId is string => !!parentId && !presentIds.has(parentId)))];
	let missingRoots: CommentRow[] = [];
	if (missingRootIds.length) {
		const placeholders = missingRootIds.map(() => "?").join(", ");
		const { results } = await env.DB
			.prepare(
				`SELECT id, user_id, author_name, body, created_at, parent_id, anchor, mentions, resolved_at
				 FROM ep_drive_comments WHERE item_id = ? AND id IN (${placeholders})`,
			)
			.bind(id, ...missingRootIds)
			.all<CommentRow>();
		missingRoots = results ?? [];
	}
	const comments = [...missingRoots, ...newest].sort((a, b) => Number(a.created_at) - Number(b.created_at));

	return NextResponse.json(
		{
			comments: comments.map((row) => toCommentDto(row, user.id)),
			activity: (activityRows ?? []).map((a) => ({
				id: a.id,
				userId: a.user_id,
				actorName: a.actor_name,
				action: a.action,
				detail: a.detail,
				createdAt: Number(a.created_at),
			})),
			// For the @mention picker: only people who already have access.
			people,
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
	const anchor = parsed.data.anchor === undefined ? null : sanitizeAnchor(parsed.data.anchor);
	if (parsed.data.anchor !== undefined && !anchor) {
		return NextResponse.json({ error: "Invalid comment anchor" }, { status: 400 });
	}

	await ensureActivityTables(env.DB);

	// Replies attach to the thread root so threads stay one level deep.
	let rootId: string | null = null;
	let rootAuthorId: string | null = null;
	if (parsed.data.parentId) {
		const parent = await env.DB
			.prepare(`SELECT id, user_id, parent_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
			.bind(parsed.data.parentId, id)
			.first<{ id: string; user_id: string; parent_id: string | null }>();
		if (!parent) return NextResponse.json({ error: "Parent comment not found" }, { status: 404 });
		rootId = parent.parent_id ?? parent.id;
		if (rootId !== parent.id) {
			const root = await env.DB
				.prepare(`SELECT user_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
				.bind(rootId, id)
				.first<{ user_id: string }>();
			rootAuthorId = root?.user_id ?? null;
		} else {
			rootAuthorId = parent.user_id;
		}
	}

	const people = await getItemPeople(db, item);
	const mentioned = resolveMentions(parsed.data.body, people, user.id);

	const commentId = newId("dcm");
	const actId = newId("dac");
	const now = Date.now();
	const authorName = user.name || user.email;

	await env.DB
		.prepare(
			`INSERT INTO ep_drive_comments (id, item_id, user_id, author_name, body, created_at, parent_id, anchor, mentions)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			commentId,
			id,
			user.id,
			authorName,
			parsed.data.body,
			now,
			rootId,
			rootId ? null : anchor ? JSON.stringify(anchor) : null,
			JSON.stringify(mentioned.map((person) => person.userId)),
		)
		.run();
	await env.DB
		.prepare(`INSERT INTO ep_drive_activity (id, item_id, user_id, actor_name, action, detail, created_at) VALUES (?, ?, ?, ?, 'commented', ?, ?)`)
		.bind(actId, id, user.id, authorName, parsed.data.body.slice(0, 120), now)
		.run();

	// @mentions always notify; a reply also notifies the thread author.
	const notifyIds = new Set(mentioned.map((person) => person.userId));
	if (rootAuthorId && rootAuthorId !== user.id) notifyIds.add(rootAuthorId);
	const anchorText = anchorLabel(anchor);
	await notifyPeople(env, item, [...notifyIds], {
		title: `${authorName} · ${item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, "")}`,
		body: `${anchorText ? `“${anchorText.slice(0, 80)}” — ` : ""}${parsed.data.body.slice(0, 160)}`,
		tag: `comment-${commentId}`,
	});

	return NextResponse.json(
		{
			comment: {
				id: commentId,
				userId: user.id,
				authorName,
				body: parsed.data.body,
				canDelete: true,
				createdAt: now,
				parentId: rootId,
				anchor: rootId ? null : anchor,
				mentions: mentioned.map((person) => person.userId),
				resolvedAt: null,
			},
			mentioned: mentioned.map((person) => person.name),
		},
		{ status: 201 },
	);
}

/** Resolve/reopen a thread (root comment) or edit your own comment. */
export async function PATCH(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });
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
	const parsed = patchSchema.safeParse(rawBody);
	if (!parsed.success || (parsed.data.resolved === undefined && parsed.data.body === undefined)) {
		return NextResponse.json({ error: "commentId and resolved or body are required" }, { status: 400 });
	}

	await ensureActivityTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT id, user_id, parent_id, mentions FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
		.bind(parsed.data.commentId, id)
		.first<{ id: string; user_id: string; parent_id: string | null; mentions: string | null }>();
	if (!row) return NextResponse.json({ error: "Comment not found" }, { status: 404 });

	if (parsed.data.body !== undefined) {
		if (row.user_id !== user.id) return NextResponse.json({ error: "Only the author can edit this comment" }, { status: 403 });
		const people = await getItemPeople(db, item);
		const mentioned = resolveMentions(parsed.data.body, people, user.id);
		const previousMentionIds = new Set(parseStoredMentions(row.mentions));
		await env.DB
			.prepare(`UPDATE ep_drive_comments SET body = ?, mentions = ? WHERE id = ? AND item_id = ? AND user_id = ?`)
			.bind(parsed.data.body, JSON.stringify(mentioned.map((person) => person.userId)), row.id, id, user.id)
			.run();
		const newlyMentioned = mentioned.filter((person) => !previousMentionIds.has(person.userId));
		if (newlyMentioned.length) {
			const authorName = user.name || user.email;
			await notifyPeople(env, item, newlyMentioned.map((person) => person.userId), {
				title: `${authorName} · ${item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, "")}`,
				body: parsed.data.body.slice(0, 160),
				tag: `comment-${row.id}`,
			});
		}
	}
	if (parsed.data.resolved !== undefined) {
		const rootId = row.parent_id ?? row.id;
		await env.DB
			.prepare(`UPDATE ep_drive_comments SET resolved_at = ?, resolved_by = ? WHERE id = ? AND item_id = ?`)
			.bind(parsed.data.resolved ? Date.now() : null, parsed.data.resolved ? user.id : null, rootId, id)
			.run();
	}
	return NextResponse.json({ ok: true });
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
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });
	const role = await getDriveRole(db, user.id, item);
	if (!role) return NextResponse.json({ error: "Item not found" }, { status: 404 });
	if (!canCommentDrive(role)) {
		return NextResponse.json({ error: "Viewers cannot comment on this item" }, { status: 403 });
	}

	await ensureActivityTables(env.DB);
	// Deleting your own thread root removes its replies with it.
	const row = await env.DB
		.prepare(`SELECT id, user_id, parent_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
		.bind(commentId, id)
		.first<{ id: string; user_id: string; parent_id: string | null }>();
	if (!row) return NextResponse.json({ error: "Comment not found" }, { status: 404 });
	if (row.user_id !== user.id) return NextResponse.json({ error: "Only the author can delete this comment" }, { status: 403 });
	if (!row.parent_id) {
		await env.DB.prepare(`DELETE FROM ep_drive_comments WHERE item_id = ? AND parent_id = ?`).bind(id, commentId).run();
	}
	await env.DB.prepare(`DELETE FROM ep_drive_comments WHERE id = ? AND item_id = ? AND user_id = ?`).bind(commentId, id, user.id).run();
	return NextResponse.json({ ok: true });
}
