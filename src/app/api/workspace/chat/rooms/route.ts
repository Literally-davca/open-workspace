import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";

async function ensureChatTables(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_rooms (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL DEFAULT 'space',
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				created_by TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_members (
				room_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				joined_at BIGINT NOT NULL,
				PRIMARY KEY (room_id, user_id)
			)`,
		)
		.run();
}

const createRoomSchema = z.object({
	kind: z.enum(["space", "dm"]).default("space"),
	name: z.string().trim().min(1).max(100),
	description: z.string().max(300).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatTables(env.DB);

	// Auto-seed #general Space if no spaces exist yet.
	const anyRoom = await env.DB.prepare(`SELECT id FROM ep_chat_rooms WHERE kind = 'space' LIMIT 1`).first<{ id: string }>();
	if (!anyRoom) {
		const now = Date.now();
		await env.DB
			.prepare(`INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES ('room_general', 'space', 'general', 'Team-wide announcements & chat', ?, ?)`)
			.bind(user.id, now)
			.run();
	}

	const { results } = await env.DB
		.prepare(
			`SELECT r.id, r.kind, r.name, r.description, r.created_at
			 FROM ep_chat_rooms r
			 LEFT JOIN ep_chat_members m ON m.room_id = r.id AND m.user_id = ?
			 WHERE r.kind = 'space' OR m.user_id IS NOT NULL
			 ORDER BY r.kind ASC, r.name ASC
			 LIMIT 100`,
		)
		.bind(user.id)
		.all<{ id: string; kind: string; name: string; description: string; created_at: number }>();

	return NextResponse.json(
		{
			rooms: (results ?? []).map((r) => ({
				id: r.id,
				kind: r.kind as "space" | "dm",
				name: r.name,
				description: r.description,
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
	await ensureChatTables(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createRoomSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid room payload" }, { status: 400 });

	const id = newId("crm");
	const now = Date.now();
	await env.DB
		.prepare(`INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
		.bind(id, parsed.data.kind, parsed.data.name, parsed.data.description ?? "", user.id, now)
		.run();
	await env.DB
		.prepare(`INSERT INTO ep_chat_members (room_id, user_id, joined_at) VALUES (?, ?, ?)`)
		.bind(id, user.id, now)
		.run();

	return NextResponse.json(
		{ room: { id, kind: parsed.data.kind, name: parsed.data.name, description: parsed.data.description ?? "", createdAt: now } },
		{ status: 201 },
	);
}
