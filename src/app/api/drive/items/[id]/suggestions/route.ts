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
import { sanitizeAnchor, type CommentAnchor, type SuggestionStatus } from "@/lib/workspace/doc-review";

type Params = { params: Promise<{ id: string }> };

const createSchema = z
	.object({
		original: z.string().max(4000).default(""),
		replacement: z.string().max(4000).default(""),
		anchor: z.unknown().optional(),
	})
	.refine((value) => value.original !== value.replacement, { message: "Suggestion changes nothing" });

const decideSchema = z.object({
	suggestionId: z.string().min(1).max(128),
	decision: z.enum(["accepted", "rejected"]),
});

type SuggestionRow = {
	id: string;
	user_id: string;
	author_name: string;
	original: string;
	replacement: string;
	anchor: string | null;
	status: string;
	created_at: number;
};

function parseAnchor(raw: string | null): CommentAnchor | null {
	if (!raw) return null;
	try {
		return sanitizeAnchor(JSON.parse(raw));
	} catch {
		return null;
	}
}

async function loadItem(request: Request, id: string) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
	}
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file") {
		return { error: NextResponse.json({ error: "File not found" }, { status: 404 }) } as const;
	}
	const role = await getDriveRole(db, user.id, item);
	if (!role) return { error: NextResponse.json({ error: "File not found" }, { status: 404 }) } as const;
	return { env, db, user, item, role } as const;
}

export async function GET(request: Request, { params }: Params) {
	const { id } = await params;
	const loaded = await loadItem(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, role } = loaded;
	await ensureReviewTables(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT id, user_id, author_name, original, replacement, anchor, status, created_at
			 FROM ep_drive_suggestions WHERE item_id = ? ORDER BY created_at DESC LIMIT 200`,
		)
		.bind(id)
		.all<SuggestionRow>();
	return NextResponse.json(
		{
			suggestions: (results ?? []).map((row) => ({
				id: row.id,
				userId: row.user_id,
				authorName: row.author_name,
				original: row.original,
				replacement: row.replacement,
				anchor: parseAnchor(row.anchor),
				status: (["pending", "accepted", "rejected"].includes(row.status) ? row.status : "pending") as SuggestionStatus,
				createdAt: Number(row.created_at),
				canDecide: canEditDrive(role),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request, { params }: Params) {
	const { id } = await params;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const loaded = await loadItem(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, db, user, item, role } = loaded;
	// Suggesting is the commenter workflow: no edit rights needed.
	if (!canCommentDrive(role)) {
		return NextResponse.json({ error: "Viewers cannot suggest changes to this file" }, { status: 403 });
	}
	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid suggestion" }, { status: 400 });
	const anchor = parsed.data.anchor === undefined ? null : sanitizeAnchor(parsed.data.anchor);
	if (parsed.data.anchor !== undefined && !anchor) {
		return NextResponse.json({ error: "Invalid suggestion anchor" }, { status: 400 });
	}
	if (!parsed.data.original && anchor?.kind !== "text") {
		return NextResponse.json({ error: "An insertion suggestion needs a text anchor" }, { status: 400 });
	}

	await ensureReviewTables(env.DB);
	const suggestionId = newId("dsg");
	const now = Date.now();
	const authorName = user.name || user.email;
	await env.DB
		.prepare(
			`INSERT INTO ep_drive_suggestions (id, item_id, user_id, author_name, original, replacement, anchor, status, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
		)
		.bind(suggestionId, id, user.id, authorName, parsed.data.original, parsed.data.replacement, anchor ? JSON.stringify(anchor) : null, now)
		.run();

	// Notify the owner (and anyone @mentioned in the proposed text).
	const people = await getItemPeople(db, item);
	const mentioned = resolveMentions(parsed.data.replacement, people, user.id);
	const notifyIds = new Set(mentioned.map((person) => person.userId));
	if (item.ownerId !== user.id) notifyIds.add(item.ownerId);
	await notifyPeople(env, item, [...notifyIds], {
		title: `${authorName} · ${item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, "")}`,
		body: parsed.data.original
			? `Suggested: “${parsed.data.original.slice(0, 70)}” → “${parsed.data.replacement.slice(0, 70)}”`
			: `Suggested adding: “${parsed.data.replacement.slice(0, 120)}”`,
		tag: `suggestion-${suggestionId}`,
	});

	return NextResponse.json(
		{
			suggestion: {
				id: suggestionId,
				userId: user.id,
				authorName,
				original: parsed.data.original,
				replacement: parsed.data.replacement,
				anchor,
				status: "pending" as SuggestionStatus,
				createdAt: now,
				canDecide: canEditDrive(role),
			},
		},
		{ status: 201 },
	);
}

/**
 * Records the decision. Accepting does not rewrite the file here: the
 * editor that accepted applies the change to its document and saves through
 * the normal save pipeline, so collab/versioning stay in one place.
 */
export async function PATCH(request: Request, { params }: Params) {
	const { id } = await params;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const loaded = await loadItem(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, user, item, role } = loaded;
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "Only editors can accept or reject suggestions" }, { status: 403 });
	}
	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = decideSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "suggestionId and decision are required" }, { status: 400 });

	await ensureReviewTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT id, user_id, status FROM ep_drive_suggestions WHERE id = ? AND item_id = ?`)
		.bind(parsed.data.suggestionId, id)
		.first<{ id: string; user_id: string; status: string }>();
	if (!row) return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });
	if (row.status !== "pending") {
		return NextResponse.json({ error: "This suggestion was already decided" }, { status: 409 });
	}
	const decided = await env.DB
		.prepare(`UPDATE ep_drive_suggestions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND item_id = ? AND status = 'pending'`)
		.bind(parsed.data.decision, user.id, Date.now(), row.id, id)
		.run();
	if (!decided.meta.changes) {
		return NextResponse.json({ error: "This suggestion was already decided" }, { status: 409 });
	}

	if (row.user_id !== user.id) {
		await notifyPeople(env, item, [row.user_id], {
			title: `${user.name || user.email} · ${item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, "")}`,
			body: parsed.data.decision === "accepted" ? "Your suggestion was accepted." : "Your suggestion was rejected.",
			tag: `suggestion-${row.id}`,
		});
	}
	return NextResponse.json({ ok: true });
}
