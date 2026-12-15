import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

async function ensureStarsTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_stars (
				user_id TEXT NOT NULL,
				item_id TEXT NOT NULL,
				created_at BIGINT NOT NULL,
				PRIMARY KEY (user_id, item_id)
			)`,
		)
		.run();
}

const starSchema = z.object({
	itemId: z.string().min(1),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureStarsTable(env.DB);
	const { results } = await env.DB
		.prepare(`SELECT item_id FROM ep_drive_stars WHERE user_id = ? ORDER BY created_at DESC`)
		.bind(user.id)
		.all<{ item_id: string }>();
	return NextResponse.json(
		{ itemIds: (results ?? []).map((r) => r.item_id) },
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
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	await ensureStarsTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = starSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "itemId is required" }, { status: 400 });

	// Only items the caller can actually open may be starred; anything else is a 404.
	const db = getDb(env);
	const item = await getDriveItem(db, parsed.data.itemId);
	if (!item || !(await getDriveRole(db, user.id, item))) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}

	const existing = await env.DB
		.prepare(`SELECT item_id FROM ep_drive_stars WHERE user_id = ? AND item_id = ? LIMIT 1`)
		.bind(user.id, parsed.data.itemId)
		.first<{ item_id: string }>();
	if (!existing) {
		await env.DB
			.prepare(`INSERT INTO ep_drive_stars (user_id, item_id, created_at) VALUES (?, ?, ?)`)
			.bind(user.id, parsed.data.itemId, Date.now())
			.run();
	}
	return NextResponse.json({ starred: true }, { status: 201 });
}

export async function DELETE(request: Request) {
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
	await ensureStarsTable(env.DB);
	const itemId = new URL(request.url).searchParams.get("itemId")?.trim();
	if (!itemId) return NextResponse.json({ error: "itemId is required" }, { status: 400 });
	await env.DB.prepare(`DELETE FROM ep_drive_stars WHERE user_id = ? AND item_id = ?`).bind(user.id, itemId).run();
	return NextResponse.json({ starred: false });
}
