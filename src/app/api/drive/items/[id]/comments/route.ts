import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { ensureReviewTables, getItemPeople, notifyPeople, resolveMentions } from "@/lib/drive/review";
import { canCommentDrive, canEditDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { anchorLabel, sanitizeAnchor, type CommentAnchor } from "@/lib/workspace/doc-review";

type Params = { params: Promise<{ id: string }> };

/**
 * Dedicated comments API for a Drive item (documents included), backed by
 * the same ep_drive_comments table as the activity feed. Suggestions live
 * at ../suggestions with the same permission model:
 *  - read: anyone who can open the item (view/comment/edit/owner)
 *  - create / reply: comment role or higher
 *  - resolve / reopen a thread: the thread author, or an editor/owner
 *  - delete: the comment author
 * Anonymous share-link visitors are not accepted here; the suggestions
 * endpoint is the one that supports them.
 */

const createSchema = z.object({
	body: z.string().trim().min(1).max(4000),
	/** Reply target: any comment in the thread; stored against the thread root. */
	parentId: z.string().min(1).max(128).optional(),
	anchor: z.unknown().optional(),
});

const patchSchema = z.object({
	commentId: z.string().min(1).max(128),
	resolved: z.boolean(),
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
	resolved_by: string | null;
};

function parseAnchor(raw: string | null): CommentAnchor | null {
	if (!raw) return null;
	try {
		return sanitizeAnchor(JSON.parse(raw));
	} catch {
		return null;
	}
}

function parseMentions(raw: string | null): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
	} catch {
		return [];
	}
}

async function loadActor(request: Request, id: string, mutation: boolean) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
	}
	if (mutation && !hasValidSessionMutationOrigin(request)) {
		return { error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) } as const;
	}
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item) return { error: NextResponse.json({ error: "Item not found" }, { status: 404 }) } as const;
	const role = await getDriveRole(db, user.id, item);
	// No access answers 404, exactly like a missing item: existence is not leaked.
	if (!role) return { error: NextResponse.json({ error: "Item not found" }, { status: 404 }) } as const;
	return { env, db, user, item, role, error: null } as const;
}

function toDto(row: CommentRow, userId: string, canEdit: boolean) {
	return {
		id: row.id,
		userId: row.user_id,
		authorName: row.author_name,
		body: row.body,
		createdAt: Number(row.created_at),
		parentId: row.parent_id,
		anchor: parseAnchor(row.anchor),
		mentions: parseMentions(row.mentions),
		resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
		resolvedBy: row.resolved_by,
		canDelete: row.user_id === userId,
		canResolve: !row.parent_id && (row.user_id === userId || canEdit),
	};
}

export async function GET(request: Request, { params }: Params) {
	const { id } = await params;
	const actor = await loadActor(request, id, false);
	if (actor.error) return actor.error;
	const { env, user, role } = actor;
	await ensureReviewTables(env.DB);
	const includeResolved = new URL(request.url).searchParams.get("resolved") !== "0";
	const { results } = await env.DB
		.prepare(
			`SELECT id, user_id, author_name, body, created_at, parent_id, anchor, mentions, resolved_at, resolved_by
			 FROM ep_drive_comments WHERE item_id = ? ORDER BY created_at ASC, id ASC LIMIT 500`,
		)
		.bind(id)
		.all<CommentRow>();
	const rows = results ?? [];
	const resolvedRoots = new Set(rows.filter((row) => !row.parent_id && row.resolved_at !== null).map((row) => row.id));
	const visible = includeResolved
		? rows
		: rows.filter((row) => !resolvedRoots.has(row.parent_id ?? row.id));
	return NextResponse.json(
		{
			role,
			canComment: canCommentDrive(role),
			comments: visible.map((row) => toDto(row, user.id, canEditDrive(role))),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request, { params }: Params) {
	const { id } = await params;
	const actor = await loadActor(request, id, true);
	if (actor.error) return actor.error;
	const { env, db, user, item, role } = actor;
	if (!canCommentDrive(role)) {
		return NextResponse.json({ error: "Viewers cannot comment on this item" }, { status: 403 });
	}
	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Comment body is required" }, { status: 400 });
	const anchor = parsed.data.anchor === undefined ? null : sanitizeAnchor(parsed.data.anchor);
	if (parsed.data.anchor !== undefined && !anchor) {
		return NextResponse.json({ error: "Invalid comment anchor" }, { status: 400 });
	}

	await ensureReviewTables(env.DB);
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
				createdAt: now,
				parentId: rootId,
				anchor: rootId ? null : anchor,
				mentions: mentioned.map((person) => person.userId),
				resolvedAt: null,
				resolvedBy: null,
				canDelete: true,
				canResolve: !rootId,
			},
			mentioned: mentioned.map((person) => person.name),
		},
		{ status: 201 },
	);
}

/** Resolve or reopen a thread (its root comment). */
export async function PATCH(request: Request, { params }: Params) {
	const { id } = await params;
	const actor = await loadActor(request, id, true);
	if (actor.error) return actor.error;
	const { env, user, role } = actor;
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
	if (!parsed.success) return NextResponse.json({ error: "commentId and resolved are required" }, { status: 400 });

	await ensureReviewTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT id, user_id, parent_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
		.bind(parsed.data.commentId, id)
		.first<{ id: string; user_id: string; parent_id: string | null }>();
	if (!row) return NextResponse.json({ error: "Comment not found" }, { status: 404 });
	const rootId = row.parent_id ?? row.id;
	let rootAuthorId = row.user_id;
	if (rootId !== row.id) {
		const root = await env.DB
			.prepare(`SELECT user_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
			.bind(rootId, id)
			.first<{ user_id: string }>();
		rootAuthorId = root?.user_id ?? "";
	}
	if (rootAuthorId !== user.id && !canEditDrive(role)) {
		return NextResponse.json({ error: "Only the thread author or an editor can resolve this thread" }, { status: 403 });
	}
	await env.DB
		.prepare(`UPDATE ep_drive_comments SET resolved_at = ?, resolved_by = ? WHERE id = ? AND item_id = ?`)
		.bind(parsed.data.resolved ? Date.now() : null, parsed.data.resolved ? user.id : null, rootId, id)
		.run();
	return NextResponse.json({ ok: true, commentId: rootId, resolved: parsed.data.resolved });
}

export async function DELETE(request: Request, { params }: Params) {
	const { id } = await params;
	const actor = await loadActor(request, id, true);
	if (actor.error) return actor.error;
	const { env, user, role } = actor;
	if (!canCommentDrive(role)) {
		return NextResponse.json({ error: "Viewers cannot comment on this item" }, { status: 403 });
	}
	const commentId = new URL(request.url).searchParams.get("commentId")?.trim();
	if (!commentId) return NextResponse.json({ error: "commentId is required" }, { status: 400 });
	await ensureReviewTables(env.DB);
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
