import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

/**
 * The signed-in user's AI assistant side-panel state (open, full size), following the theme
 * preference pattern: the browser mirrors it to localStorage per user for instant restore, and
 * this copy makes it follow the account across devices. `updatedAt` is the client's change
 * timestamp and decides which copy wins, so a stale tab cannot overwrite a newer choice.
 */

export type AssistantPanelPreference = { open: boolean; fullSize: boolean; updatedAt: number };

async function ensureTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_user_assistant_preferences (
				user_id TEXT PRIMARY KEY,
				panel_open INTEGER NOT NULL DEFAULT 0,
				panel_full_size INTEGER NOT NULL DEFAULT 0,
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
}

const preferenceSchema = z.object({
	open: z.boolean(),
	fullSize: z.boolean().default(false),
	updatedAt: z.number().int().min(0).default(0),
});

async function readPreference(db: D1Database, userId: string): Promise<AssistantPanelPreference> {
	const row = await db
		.prepare(`SELECT panel_open, panel_full_size, updated_at FROM ep_user_assistant_preferences WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ panel_open: number; panel_full_size: number; updated_at: number }>();
	if (!row) return { open: false, fullSize: false, updatedAt: 0 };
	return { open: Boolean(row.panel_open), fullSize: Boolean(row.panel_full_size), updatedAt: Number(row.updated_at) };
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTable(env.DB);
	return NextResponse.json(
		{ preference: await readPreference(env.DB, user.id) },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	await ensureTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = preferenceSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid assistant panel preference" }, { status: 400 });

	const existing = await readPreference(env.DB, user.id);
	if (existing.updatedAt > parsed.data.updatedAt) {
		return NextResponse.json({ preference: existing });
	}

	await env.DB
		.prepare(
			`INSERT INTO ep_user_assistant_preferences (user_id, panel_open, panel_full_size, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(user_id) DO UPDATE SET panel_open = excluded.panel_open,
				panel_full_size = excluded.panel_full_size, updated_at = excluded.updated_at`,
		)
		.bind(user.id, parsed.data.open ? 1 : 0, parsed.data.fullSize ? 1 : 0, parsed.data.updatedAt)
		.run();
	return NextResponse.json({ preference: parsed.data });
}
