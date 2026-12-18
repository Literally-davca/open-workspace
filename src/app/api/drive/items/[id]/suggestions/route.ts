import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { getClientIp } from "@/lib/auth/client-ip";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { ensureReviewTables, getItemPeople, notifyPeople, resolveMentions } from "@/lib/drive/review";
import { resolveShareEditorSession } from "@/lib/drive/share-links";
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
		authorName: z.string().trim().min(2).max(60).optional(),
	})
	.refine((value) => value.original !== value.replacement, { message: "Suggestion changes nothing" });

const patchSchema = z.union([
	z.object({
		suggestionId: z.string().min(1).max(128),
		decision: z.enum(["accepted", "rejected"]),
	}),
	z.object({
		suggestionId: z.string().min(1).max(128),
		replacement: z.string().max(4000),
	}),
]);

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

// In-memory rate limit for anonymous share-link suggestions: 20 per 15 min per IP+item
const anonRateWindow = new Map<string, { count: number; resetAt: number }>();
const ANON_LIMIT = 20;
const ANON_WINDOW_MS = 15 * 60 * 1000;

function checkAnonRateLimit(key: string): boolean {
	const now = Date.now();
	const entry = anonRateWindow.get(key);
	if (!entry || now > entry.resetAt) {
		anonRateWindow.set(key, { count: 1, resetAt: now + ANON_WINDOW_MS });
		return true;
	}
	if (entry.count >= ANON_LIMIT) return false;
	entry.count += 1;
	return true;
}

function parseAnchor(raw: string | null): CommentAnchor | null {
	if (!raw) return null;
	try {
		return sanitizeAnchor(JSON.parse(raw));
	} catch {
		return null;
	}
}

const ANON_ACTOR_COOKIE = "ow_anon_suggest";

/**
 * Per-browser anonymous identity. Previously every anonymous holder
 * of the same share link shared one actor id (`anon-share:<linkId>`),
 * so anyone with the link could edit or delete anyone else's pending
 * suggestion. A random HttpOnly cookie (issued on the first POST)
 * distinguishes browsers; suggestions made before this cookie
 * existed keep the legacy shared id and stay editable by link
 * holders until decided.
 */
function anonActorId(request: Request): string | null {
	const header = request.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === ANON_ACTOR_COOKIE) {
			const value = rest.join("=").trim();
			if (/^[A-Za-z0-9_-]{16,64}$/.test(value)) return `anon:${value}`;
		}
	}
	return null;
}

function issueAnonActorCookie(request: Request, itemId: string): { actorId: string; setCookie: string } {
	const bytes = crypto.getRandomValues(new Uint8Array(18));
	const value = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return {
		actorId: `anon:${value}`,
		setCookie: `${ANON_ACTOR_COOKIE}=${value}; Path=/api/drive/items/${encodeURIComponent(itemId)}; Max-Age=${60 * 60 * 24 * 30}; HttpOnly; SameSite=Lax${secure}`,
	};
}

async function loadSuggestionActor(request: Request, id: string) {
	const env = getEnv();
	const db = getDb(env);
	const user = await getCurrentUser(env, request).catch(() => null);
	if (user) {
		const item = await getDriveItem(db, id);
		if (item && item.kind === "file") {
			const role = await getDriveRole(db, user.id, item);
			if (role) {
				return {
					env,
					db,
					user,
					item,
					role,
					actorId: user.id,
					canSuggest: canCommentDrive(role),
					canEdit: canEditDrive(role),
					isAnonymous: false,
				} as const;
			}
		}
	}

	const share = await resolveShareEditorSession(db, request, id).catch(() => null);
	if (share && share.item.kind === "file") {
		const canEdit = share.permission === "edit";
		const canSuggest = share.permission === "suggest" || share.permission === "edit";
		const actorId = user
			? user.id
			: (anonActorId(request) ?? `anon-share:${share.link?.id ?? "legacy"}`);
		return {
			env,
			db,
			user,
			item: share.item,
			role: canEdit ? ("edit" as const) : canSuggest ? ("comment" as const) : ("view" as const),
			actorId,
			canSuggest,
			canEdit,
			isAnonymous: !user,
		} as const;
	}

	return {
		error: NextResponse.json({ error: user ? "File not found" : "Unauthorized" }, { status: user ? 404 : 401 }),
	} as const;
}

export async function GET(request: Request, { params }: Params) {
	const { id } = await params;
	const loaded = await loadSuggestionActor(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, actorId, canEdit } = loaded;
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
			suggestions: (results ?? []).map((row) => {
				const status = (["pending", "accepted", "rejected"].includes(row.status) ? row.status : "pending") as SuggestionStatus;
				return {
					id: row.id,
					userId: row.user_id,
					authorName: row.author_name,
					original: row.original,
					replacement: row.replacement,
					anchor: parseAnchor(row.anchor),
					status,
					createdAt: Number(row.created_at),
					canDecide: canEdit,
					canEditOwn: status === "pending" && row.user_id === actorId,
				};
			}),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request, { params }: Params) {
	const { id } = await params;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const loaded = await loadSuggestionActor(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, db, user, item, canSuggest, canEdit, isAnonymous } = loaded;
	let { actorId } = loaded;
	let anonSetCookie: string | null = null;
	if (isAnonymous && actorId.startsWith("anon-share:")) {
		const issued = issueAnonActorCookie(request, id);
		actorId = issued.actorId;
		anonSetCookie = issued.setCookie;
	}

	if (!canSuggest) {
		return NextResponse.json({ error: "Viewers cannot suggest changes to this file" }, { status: 403 });
	}

	if (isAnonymous) {
		const ip = getClientIp(request) || "unknown";
		if (!checkAnonRateLimit(`${ip}:${id}`)) {
			return NextResponse.json({ error: "Too many suggestions, please try again later" }, { status: 429 });
		}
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

	const authorName = user
		? user.name || user.email
		: parsed.data.authorName?.trim() || "";
	if (!authorName) {
		return NextResponse.json({ error: "Display name is required for anonymous suggestions" }, { status: 400 });
	}

	await ensureReviewTables(env.DB);
	const suggestionId = newId("dsg");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_drive_suggestions (id, item_id, user_id, author_name, original, replacement, anchor, status, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
		)
		.bind(suggestionId, id, actorId, authorName, parsed.data.original, parsed.data.replacement, anchor ? JSON.stringify(anchor) : null, now)
		.run();

	// Notify the owner (and anyone @mentioned in the proposed text).
	const people = await getItemPeople(db, item);
	const mentioned = resolveMentions(parsed.data.replacement, people, actorId);
	const notifyIds = new Set(mentioned.map((person) => person.userId));
	if (item.ownerId !== actorId) notifyIds.add(item.ownerId);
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
				userId: actorId,
				authorName,
				original: parsed.data.original,
				replacement: parsed.data.replacement,
				anchor,
				status: "pending" as SuggestionStatus,
				createdAt: now,
				canDecide: canEdit,
				canEditOwn: true,
			},
		},
		{
			status: 201,
			...(anonSetCookie ? { headers: { "Set-Cookie": anonSetCookie } } : {}),
		},
	);
}

/**
 * Records a decision (accept/reject by editors) OR updates the replacement text
 * of the author's own pending suggestion.
 */
export async function PATCH(request: Request, { params }: Params) {
	const { id } = await params;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const loaded = await loadSuggestionActor(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, user, item, actorId, canEdit } = loaded;

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid suggestion update" }, { status: 400 });

	await ensureReviewTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT id, user_id, original, status FROM ep_drive_suggestions WHERE id = ? AND item_id = ?`)
		.bind(parsed.data.suggestionId, id)
		.first<{ id: string; user_id: string; original: string; status: string }>();
	if (!row) return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });
	if (row.status !== "pending") {
		return NextResponse.json({ error: "This suggestion was already decided" }, { status: 409 });
	}

	// Author editing their own pending suggestion
	if ("replacement" in parsed.data) {
		if (row.user_id !== actorId) {
			return NextResponse.json({ error: "Only the suggestion author can edit it" }, { status: 403 });
		}
		if (parsed.data.replacement === row.original) {
			return NextResponse.json({ error: "Suggestion changes nothing" }, { status: 400 });
		}
		await env.DB
			.prepare(`UPDATE ep_drive_suggestions SET replacement = ? WHERE id = ? AND item_id = ? AND status = 'pending'`)
			.bind(parsed.data.replacement, row.id, id)
			.run();
		return NextResponse.json({ ok: true });
	}

	// Editor accepting or rejecting
	if (!canEdit) {
		return NextResponse.json({ error: "Only editors can accept or reject suggestions" }, { status: 403 });
	}
	const decided = await env.DB
		.prepare(`UPDATE ep_drive_suggestions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND item_id = ? AND status = 'pending'`)
		.bind(parsed.data.decision, actorId, Date.now(), row.id, id)
		.run();
	if (!decided.meta.changes) {
		return NextResponse.json({ error: "This suggestion was already decided" }, { status: 409 });
	}

	if (row.user_id !== actorId && !row.user_id.startsWith("anon-share:")) {
		await notifyPeople(env, item, [row.user_id], {
			title: `${user?.name || user?.email || "Editor"} · ${item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet|pptx)$/i, "")}`,
			body: parsed.data.decision === "accepted" ? "Your suggestion was accepted." : "Your suggestion was rejected.",
			tag: `suggestion-${row.id}`,
		});
	}
	return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request, { params }: Params) {
	const { id } = await params;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const loaded = await loadSuggestionActor(request, id);
	if ("error" in loaded) return loaded.error;
	const { env, actorId, canEdit } = loaded;

	const suggestionId = new URL(request.url).searchParams.get("suggestionId")?.trim();
	if (!suggestionId) return NextResponse.json({ error: "Missing suggestionId" }, { status: 400 });

	await ensureReviewTables(env.DB);
	const row = await env.DB
		.prepare(`SELECT id, user_id, status FROM ep_drive_suggestions WHERE id = ? AND item_id = ?`)
		.bind(suggestionId, id)
		.first<{ id: string; user_id: string; status: string }>();
	if (!row) return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });

	const isOwnPending = row.status === "pending" && row.user_id === actorId;
	if (!canEdit && !isOwnPending) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	await env.DB.prepare(`DELETE FROM ep_drive_suggestions WHERE id = ? AND item_id = ?`).bind(suggestionId, id).run();
	return NextResponse.json({ ok: true });
}
