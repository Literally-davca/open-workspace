import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

async function ensureTeamCalendarsTables(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_team_calendars (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				color TEXT NOT NULL DEFAULT '#1a73e8',
				is_team INTEGER NOT NULL DEFAULT 0,
				owner_id TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_team_calendar_members (
				calendar_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				role TEXT NOT NULL DEFAULT 'read',
				PRIMARY KEY (calendar_id, user_id)
			)`,
		)
		.run();
}

const createCalendarSchema = z.object({
	name: z.string().trim().min(1).max(100),
	color: z.string().trim().min(3).max(32).default("#1a73e8"),
	isTeam: z.boolean().default(false),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTeamCalendarsTables(env.DB);
	const { results } = await env.DB
		.prepare(
			`SELECT c.id, c.name, c.color, c.is_team, c.owner_id, c.created_at
			 FROM ep_team_calendars c
			 LEFT JOIN ep_team_calendar_members m ON m.calendar_id = c.id AND m.user_id = ?
			 WHERE c.owner_id = ? OR c.is_team = 1 OR m.user_id IS NOT NULL
			 ORDER BY c.is_team DESC, c.name ASC`,
		)
		.bind(user.id, user.id)
		.all<{ id: string; name: string; color: string; is_team: number; owner_id: string; created_at: number }>();

	return NextResponse.json(
		{
			calendars: (results ?? []).map((r) => ({
				id: r.id,
				name: r.name,
				color: r.color,
				isTeam: Boolean(r.is_team),
				isOwner: r.owner_id === user.id,
				createdAt: Number(r.created_at),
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
	await ensureTeamCalendarsTables(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createCalendarSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid calendar" }, { status: 400 });

	const id = newId("tcal");
	const now = Date.now();
	await env.DB
		.prepare(`INSERT INTO ep_team_calendars (id, name, color, is_team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
		.bind(id, parsed.data.name, parsed.data.color, parsed.data.isTeam ? 1 : 0, user.id, now)
		.run();
	await env.DB
		.prepare(`INSERT INTO ep_team_calendar_members (calendar_id, user_id, role) VALUES (?, ?, 'write')`)
		.bind(id, user.id)
		.run();

	return NextResponse.json({ calendar: { id, ...parsed.data, isOwner: true, createdAt: now } }, { status: 201 });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTeamCalendarsTables(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_team_calendars WHERE id = ? AND owner_id = ?`).bind(id, user.id).run();
	await env.DB.prepare(`DELETE FROM ep_team_calendar_members WHERE calendar_id = ?`).bind(id).run();
	return NextResponse.json({ ok: true });
}
