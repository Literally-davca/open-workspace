import { desc, eq, gt } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { sessions, users } from "@/db/schema";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const db = getDb(env);
	const now = new Date();
	const rows = await db
		.select({
			id: sessions.id,
			userId: sessions.userId,
			email: users.email,
			name: users.name,
			createdAt: sessions.createdAt,
			expiresAt: sessions.expiresAt,
		})
		.from(sessions)
		.innerJoin(users, eq(sessions.userId, users.id))
		.where(gt(sessions.expiresAt, now))
		.orderBy(desc(sessions.createdAt))
		.limit(200);

	return NextResponse.json(
		{
			sessions: rows.map((r) => ({
				id: r.id,
				userId: r.userId,
				email: r.email,
				name: r.name,
				createdAt: r.createdAt.toISOString(),
				expiresAt: r.expiresAt.toISOString(),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function DELETE(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const sessionId = new URL(request.url).searchParams.get("sessionId")?.trim();
	if (!sessionId) return NextResponse.json({ error: "sessionId is required" }, { status: 400 });

	const db = getDb(env);
	await db.delete(sessions).where(eq(sessions.id, sessionId));
	return NextResponse.json({ ok: true });
}
