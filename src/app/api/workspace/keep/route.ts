import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { orgAllowsModule } from "@/lib/admin/org";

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
				labels TEXT NOT NULL DEFAULT '[]',
				reminder_at TEXT,
				image_key TEXT,
				trashed_at BIGINT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
	// Safe additive migrations for existing installations.
	for (const ddl of [
		`ALTER TABLE ep_keep_notes ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE ep_keep_notes ADD COLUMN reminder_at TEXT`,
		`ALTER TABLE ep_keep_notes ADD COLUMN image_key TEXT`,
		`ALTER TABLE ep_keep_notes ADD COLUMN trashed_at BIGINT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
}

const colorEnum = z.enum(["default", "yellow", "blue", "green", "pink", "purple"]);

const createNoteSchema = z.object({
	title: z.string().max(200).optional(),
	content: z.string().max(20_000).optional(),
	color: colorEnum.optional(),
	pinned: z.boolean().optional(),
	labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
	reminderAt: z.string().max(64).nullable().optional(),
	imageKey: z.string().max(300).nullable().optional(),
});

const updateNoteSchema = z.object({
	id: z.string().min(1),
	title: z.string().max(200).optional(),
	content: z.string().max(20_000).optional(),
	color: colorEnum.optional(),
	pinned: z.boolean().optional(),
	archived: z.boolean().optional(),
	trashed: z.boolean().optional(),
	labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
	reminderAt: z.string().max(64).nullable().optional(),
	imageKey: z.string().max(300).nullable().optional(),
});

/**
 * A note image is either a workspace-media URL minted by the media
 * pipeline or a legacy bucket key under the caller's own prefix (served
 * by /api/workspace/keep/image, which re-checks the prefix). External
 * URLs or another user's key must not be stored: the note would render
 * them as an <img> for its owner.
 */
function isAllowedKeepImageKey(imageKey: string | null | undefined, userId: string): boolean {
	if (imageKey === null || imageKey === undefined) return true;
	return (
		imageKey.startsWith("/api/workspace/media/") ||
		imageKey.startsWith(`keep-images/${userId}/`)
	);
}

function parseLabels(raw: string | null | undefined): string[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
	} catch {
		return [];
	}
}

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
	if (!(await orgAllowsModule(env.DB, user.id, "keep"))) {
		return NextResponse.json({ error: "Keep is disabled for your organization unit" }, { status: 403 });
	}
	await ensureKeepTable(env.DB);

	const url = new URL(request.url);
	const view = url.searchParams.get("view") ?? "notes"; // notes | reminders | archive | trash | all

	let sql = `SELECT id, title, content, color, pinned, archived, labels, reminder_at, image_key, trashed_at, created_at, updated_at
			 FROM ep_keep_notes
			 WHERE user_id = ?`;
	if (view === "trash") {
		sql += ` AND trashed_at IS NOT NULL`;
	} else if (view === "archive") {
		sql += ` AND trashed_at IS NULL AND archived = 1`;
	} else if (view === "reminders") {
		sql += ` AND trashed_at IS NULL AND reminder_at IS NOT NULL AND reminder_at != ''`;
	} else if (view === "notes") {
		sql += ` AND trashed_at IS NULL AND archived = 0`;
	}
	sql += ` ORDER BY pinned DESC, updated_at DESC LIMIT 200`;

	const { results } = await env.DB
		.prepare(sql)
		.bind(user.id)
		.all<{
			id: string;
			title: string;
			content: string;
			color: string;
			pinned: number;
			archived: number;
			labels: string | null;
			reminder_at: string | null;
			image_key: string | null;
			trashed_at: number | null;
			created_at: number;
			updated_at: number;
		}>();

	return NextResponse.json(
		{
			notes: (results ?? []).map((n) => ({
				id: n.id,
				title: n.title,
				content: n.content,
				color: n.color,
				pinned: Boolean(n.pinned),
				archived: Boolean(n.archived),
				labels: parseLabels(n.labels),
				reminderAt: n.reminder_at ?? null,
				imageKey: n.image_key ?? null,
				trashedAt: n.trashed_at ? Number(n.trashed_at) : null,
				createdAt: Number(n.created_at),
				updatedAt: Number(n.updated_at),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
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
	if (!(await orgAllowsModule(env.DB, user.id, "keep"))) {
		return NextResponse.json({ error: "Keep is disabled for your organization unit" }, { status: 403 });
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
	if (!isAllowedKeepImageKey(parsed.data.imageKey, user.id)) {
		return NextResponse.json({ error: "Invalid note image" }, { status: 400 });
	}

	const id = newId("knt");
	const now = Date.now();
	const labels = [...new Set(parsed.data.labels ?? [])];
	await env.DB
		.prepare(
			`INSERT INTO ep_keep_notes (id, user_id, title, content, color, pinned, archived, labels, reminder_at, image_key, trashed_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?)`,
		)
		.bind(
			id,
			user.id,
			parsed.data.title ?? "",
			parsed.data.content ?? "",
			parsed.data.color ?? "default",
			parsed.data.pinned ? 1 : 0,
			JSON.stringify(labels),
			parsed.data.reminderAt ?? null,
			parsed.data.imageKey ?? null,
			now,
			now,
		)
		.run();

	return NextResponse.json(
		{
			note: {
				id,
				title: parsed.data.title ?? "",
				content: parsed.data.content ?? "",
				color: parsed.data.color ?? "default",
				pinned: Boolean(parsed.data.pinned),
				archived: false,
				labels,
				reminderAt: parsed.data.reminderAt ?? null,
				imageKey: parsed.data.imageKey ?? null,
				trashedAt: null,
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
	if (!(await orgAllowsModule(env.DB, user.id, "keep"))) {
		return NextResponse.json({ error: "Keep is disabled for your organization unit" }, { status: 403 });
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
	if (!isAllowedKeepImageKey(parsed.data.imageKey, user.id)) {
		return NextResponse.json({ error: "Invalid note image" }, { status: 400 });
	}

	const existing = await env.DB
		.prepare(
			`SELECT id, title, content, color, pinned, archived, labels, reminder_at, image_key, trashed_at
			 FROM ep_keep_notes WHERE id = ? AND user_id = ? LIMIT 1`,
		)
		.bind(parsed.data.id, user.id)
		.first<{
			id: string;
			title: string;
			content: string;
			color: string;
			pinned: number;
			archived: number;
			labels: string | null;
			reminder_at: string | null;
			image_key: string | null;
			trashed_at: number | null;
		}>();
	if (!existing) {
		return NextResponse.json({ error: "Note not found" }, { status: 404 });
	}

	const now = Date.now();
	const nextTrashedAt =
		parsed.data.trashed !== undefined
			? parsed.data.trashed
				? now
				: null
			: existing.trashed_at;
	const nextLabels =
		parsed.data.labels !== undefined
			? JSON.stringify([...new Set(parsed.data.labels)])
			: existing.labels ?? "[]";

	await env.DB
		.prepare(
			`UPDATE ep_keep_notes
			 SET title = ?, content = ?, color = ?, pinned = ?, archived = ?, labels = ?, reminder_at = ?, image_key = ?, trashed_at = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
		)
		.bind(
			parsed.data.title !== undefined ? parsed.data.title : existing.title,
			parsed.data.content !== undefined ? parsed.data.content : existing.content,
			parsed.data.color ?? existing.color,
			parsed.data.pinned !== undefined ? (parsed.data.pinned ? 1 : 0) : existing.pinned,
			parsed.data.archived !== undefined ? (parsed.data.archived ? 1 : 0) : existing.archived,
			nextLabels,
			parsed.data.reminderAt !== undefined ? parsed.data.reminderAt : existing.reminder_at,
			parsed.data.imageKey !== undefined ? parsed.data.imageKey : existing.image_key,
			nextTrashedAt,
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
	if (!(await orgAllowsModule(env.DB, user.id, "keep"))) {
		return NextResponse.json({ error: "Keep is disabled for your organization unit" }, { status: 403 });
	}
	await ensureKeepTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	const result = await env.DB.prepare(`DELETE FROM ep_keep_notes WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	if (!result.meta?.changes) {
		return NextResponse.json({ error: "Note not found" }, { status: 404 });
	}
	return NextResponse.json({ ok: true });
}
