import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

async function ensureAssignmentsTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_thread_assignments (
				thread_id TEXT PRIMARY KEY,
				assignee_user_id TEXT,
				status TEXT NOT NULL DEFAULT 'open',
				updated_by TEXT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const updateSchema = z.object({
	threadId: z.string().min(1).max(160),
	assigneeUserId: z.string().max(160).nullable().optional(),
	status: z.enum(["open", "pending", "resolved"]).default("open"),
});

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureAssignmentsTable(env.DB);
	const threadId = new URL(request.url).searchParams.get("threadId")?.trim();
	if (threadId) {
		const row = await env.DB
			.prepare(`SELECT thread_id, assignee_user_id, status, updated_by, updated_at FROM ep_thread_assignments WHERE thread_id = ? LIMIT 1`)
			.bind(threadId)
			.first<{ thread_id: string; assignee_user_id: string | null; status: string; updated_by: string; updated_at: number }>();
		return NextResponse.json({ assignment: row ?? null }, { headers: { "Cache-Control": "no-store" } });
	}
	const { results } = await env.DB
		.prepare(`SELECT thread_id, assignee_user_id, status, updated_by, updated_at FROM ep_thread_assignments ORDER BY updated_at DESC LIMIT 200`)
		.all<{ thread_id: string; assignee_user_id: string | null; status: string; updated_by: string; updated_at: number }>();
	return NextResponse.json({ assignments: results ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureAssignmentsTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid assignment" }, { status: 400 });

	const now = Date.now();
	const existing = await env.DB
		.prepare(`SELECT thread_id FROM ep_thread_assignments WHERE thread_id = ? LIMIT 1`)
		.bind(parsed.data.threadId)
		.first<{ thread_id: string }>();

	if (existing) {
		await env.DB
			.prepare(`UPDATE ep_thread_assignments SET assignee_user_id = ?, status = ?, updated_by = ?, updated_at = ? WHERE thread_id = ?`)
			.bind(parsed.data.assigneeUserId ?? null, parsed.data.status, user.id, now, parsed.data.threadId)
			.run();
	} else {
		await env.DB
			.prepare(`INSERT INTO ep_thread_assignments (thread_id, assignee_user_id, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)`)
			.bind(parsed.data.threadId, parsed.data.assigneeUserId ?? null, parsed.data.status, user.id, now)
			.run();
	}

	return NextResponse.json({
		assignment: {
			threadId: parsed.data.threadId,
			assigneeUserId: parsed.data.assigneeUserId ?? null,
			status: parsed.data.status,
			updatedBy: user.id,
			updatedAt: now,
		},
	});
}
