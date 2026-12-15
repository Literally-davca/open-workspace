import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/** Notes per request; the client sends larger exports in batches of this size. */
const MAX_NOTES_PER_REQUEST = 100;
/** 100 notes of the maximum content size, with room for multi-byte text. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** 2100-01-01; imported timestamps outside a plausible range are refused. */
const MAX_TIMESTAMP = 4_102_444_800_000;

// Mirrors the table setup of /api/workspace/keep, which does not export it:
// an import can be the first thing that touches Keep on an installation.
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

// The same field limits as the Keep API itself.
const noteSchema = z.object({
	title: z.string().max(200).default(""),
	content: z.string().max(20_000).default(""),
	color: z.enum(["default", "yellow", "blue", "green", "pink", "purple"]).default("default"),
	pinned: z.boolean().default(false),
	archived: z.boolean().default(false),
	trashed: z.boolean().default(false),
	labels: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
	createdAt: z.number().int().min(0).max(MAX_TIMESTAMP).nullable().default(null),
	updatedAt: z.number().int().min(0).max(MAX_TIMESTAMP).nullable().default(null),
});

const importSchema = z.object({
	notes: z.array(noteSchema).min(1).max(MAX_NOTES_PER_REQUEST),
});

/**
 * Imports Google Keep notes parsed in the browser from a Takeout export into
 * the signed-in user's own Keep. A note with the same title, content and
 * creation time as one already stored is skipped, so re-running an import
 * (or resuming a stopped one) adds nothing twice.
 */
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
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	await ensureKeepTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, MAX_BODY_BYTES);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = importSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid import payload" }, { status: 400 });
	}

	const now = Date.now();
	let imported = 0;
	let skipped = 0;
	for (const note of parsed.data.notes) {
		const createdAt = note.createdAt ?? note.updatedAt ?? now;
		const updatedAt = Math.max(note.updatedAt ?? createdAt, createdAt);
		const existing = await env.DB
			.prepare(`SELECT id FROM ep_keep_notes WHERE user_id = ? AND title = ? AND content = ? AND created_at = ? LIMIT 1`)
			.bind(user.id, note.title, note.content, createdAt)
			.first<{ id: string }>();
		if (existing) {
			skipped += 1;
			continue;
		}
		await env.DB
			.prepare(
				`INSERT INTO ep_keep_notes (id, user_id, title, content, color, pinned, archived, labels, reminder_at, image_key, trashed_at, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
			)
			.bind(
				newId("knt"),
				user.id,
				note.title,
				note.content,
				note.color,
				note.pinned ? 1 : 0,
				note.archived ? 1 : 0,
				JSON.stringify([...new Set(note.labels)]),
				note.trashed ? updatedAt : null,
				createdAt,
				updatedAt,
			)
			.run();
		imported += 1;
	}

	return NextResponse.json({ imported, skipped });
}
