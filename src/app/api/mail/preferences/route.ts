import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

async function ensureMailPrefsTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_mail_preferences (
				user_id TEXT PRIMARY KEY,
				undo_send_seconds INTEGER NOT NULL DEFAULT 8,
				reading_pane TEXT NOT NULL DEFAULT 'right',
				gmail_tabs_enabled INTEGER NOT NULL DEFAULT 1,
				density TEXT NOT NULL DEFAULT 'comfortable',
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const prefsSchema = z.object({
	undoSendSeconds: z.number().int().min(0).max(30).optional(),
	readingPane: z.enum(["none", "right", "bottom"]).optional(),
	gmailTabsEnabled: z.boolean().optional(),
	density: z.enum(["compact", "comfortable", "default"]).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureMailPrefsTable(env.DB);
	const row = await env.DB
		.prepare(`SELECT undo_send_seconds, reading_pane, gmail_tabs_enabled, density FROM ep_mail_preferences WHERE user_id = ? LIMIT 1`)
		.bind(user.id)
		.first<{ undo_send_seconds: number; reading_pane: string; gmail_tabs_enabled: number; density: string }>();

	return NextResponse.json(
		{
			preferences: {
				undoSendSeconds: row ? Number(row.undo_send_seconds) : 8,
				readingPane: row?.reading_pane ?? "right",
				gmailTabsEnabled: row ? Boolean(row.gmail_tabs_enabled) : true,
				density: row?.density ?? "comfortable",
			},
		},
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
	await ensureMailPrefsTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = prefsSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid preferences" }, { status: 400 });

	const existing = await env.DB
		.prepare(`SELECT undo_send_seconds, reading_pane, gmail_tabs_enabled, density FROM ep_mail_preferences WHERE user_id = ? LIMIT 1`)
		.bind(user.id)
		.first<{ undo_send_seconds: number; reading_pane: string; gmail_tabs_enabled: number; density: string }>();

	const next = {
		undoSendSeconds: parsed.data.undoSendSeconds ?? (existing ? Number(existing.undo_send_seconds) : 8),
		readingPane: parsed.data.readingPane ?? existing?.reading_pane ?? "right",
		gmailTabsEnabled: parsed.data.gmailTabsEnabled ?? (existing ? Boolean(existing.gmail_tabs_enabled) : true),
		density: parsed.data.density ?? existing?.density ?? "comfortable",
	};
	const now = Date.now();

	if (existing) {
		await env.DB
			.prepare(`UPDATE ep_mail_preferences SET undo_send_seconds = ?, reading_pane = ?, gmail_tabs_enabled = ?, density = ?, updated_at = ? WHERE user_id = ?`)
			.bind(next.undoSendSeconds, next.readingPane, next.gmailTabsEnabled ? 1 : 0, next.density, now, user.id)
			.run();
	} else {
		await env.DB
			.prepare(`INSERT INTO ep_mail_preferences (user_id, undo_send_seconds, reading_pane, gmail_tabs_enabled, density, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.bind(user.id, next.undoSendSeconds, next.readingPane, next.gmailTabsEnabled ? 1 : 0, next.density, now)
			.run();
	}
	return NextResponse.json({ preferences: next });
}
