import { NextResponse } from "next/server";
import { z } from "zod";
import { eq, or } from "drizzle-orm";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { mailboxAccess, messages, users } from "@/db/schema";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { readJsonBody } from "@/lib/http/request";

/**
 * Shared-inbox collaboration state for one thread: assignment, status and
 * collision presence ("someone else is looking at / replying to this").
 * Internal notes live in conversation notes; this only carries who owns the
 * thread and who is in it right now. Access is checked against the mailbox
 * that holds the thread — previously any signed-in user could read/write it.
 */

async function ensureTables(db: D1Database) {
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
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_thread_presence (
				thread_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				activity TEXT NOT NULL DEFAULT 'viewing',
				updated_at BIGINT NOT NULL,
				PRIMARY KEY (thread_id, user_id)
			)`,
		)
		.run();
}

const PRESENCE_TTL_MS = 90_000;

const updateSchema = z.object({
	threadId: z.string().min(1).max(160),
	assigneeUserId: z.string().max(160).nullable().optional(),
	status: z.enum(["open", "pending", "resolved"]).default("open"),
});

const presenceSchema = z.object({
	threadId: z.string().min(1).max(160),
	activity: z.enum(["viewing", "replying"]).default("viewing"),
});

type Auth =
	| { error: NextResponse }
	| {
			user: Awaited<ReturnType<typeof requireUser>>;
			mailbox: NonNullable<Awaited<ReturnType<typeof getMailboxAccessLevel>>>["mailbox"];
			isShared: boolean;
	  };

async function authorizeThread(env: CloudflareEnv, request: Request, threadId: string): Promise<Auth> {
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
	const db = getDb(env);
	const [message] = await db
		.select({ mailboxId: messages.mailboxId })
		.from(messages)
		.where(or(eq(messages.threadId, threadId), eq(messages.id, threadId)))
		.limit(1);
	if (!message?.mailboxId) return { error: NextResponse.json({ error: "Thread not found" }, { status: 404 }) };
	const access = await getMailboxAccessLevel(db, user, message.mailboxId);
	if (!access?.canRead) return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
	return { user, mailbox: access.mailbox, isShared: access.mailbox.type === "shared" };
}

async function readState(env: CloudflareEnv, threadId: string, currentUserId: string) {
	const assignment = await env.DB
		.prepare(`SELECT thread_id, assignee_user_id, status, updated_by, updated_at FROM ep_thread_assignments WHERE thread_id = ? LIMIT 1`)
		.bind(threadId)
		.first<{ thread_id: string; assignee_user_id: string | null; status: string; updated_by: string; updated_at: number }>();
	const { results: presenceRows } = await env.DB
		.prepare(
			`SELECT p.user_id, p.activity, p.updated_at, u.name, u.email
			 FROM ep_thread_presence p LEFT JOIN users u ON u.id = p.user_id
			 WHERE p.thread_id = ? AND p.updated_at > ? AND p.user_id <> ?`,
		)
		.bind(threadId, Date.now() - PRESENCE_TTL_MS, currentUserId)
		.all<{ user_id: string; activity: string; updated_at: number; name: string | null; email: string | null }>()
		.catch(() => ({ results: [] as { user_id: string; activity: string; updated_at: number; name: string | null; email: string | null }[] }));
	return {
		assignment: assignment
			? {
					threadId: assignment.thread_id,
					assigneeUserId: assignment.assignee_user_id,
					status: assignment.status,
					updatedBy: assignment.updated_by,
					updatedAt: Number(assignment.updated_at),
				}
			: null,
		presence: (presenceRows ?? []).map((row) => ({
			userId: row.user_id,
			activity: row.activity,
			name: row.name,
			email: row.email,
			updatedAt: Number(row.updated_at),
		})),
	};
}

export async function GET(request: Request) {
	const env = getEnv();
	await ensureTables(env.DB);
	const threadId = new URL(request.url).searchParams.get("threadId")?.trim();
	if (!threadId) return NextResponse.json({ error: "threadId query parameter is required" }, { status: 400 });
	const auth = await authorizeThread(env, request, threadId);
	if ("error" in auth) return auth.error;
	const state = await readState(env, threadId, auth.user.id);
	// Every delegate can be assigned, not only those who may send.
	const members = auth.isShared
		? await getDb(env)
				.select({ id: users.id, name: users.name, email: users.email, disabled: users.disabled })
				.from(mailboxAccess)
				.innerJoin(users, eq(mailboxAccess.userId, users.id))
				.where(eq(mailboxAccess.mailboxId, auth.mailbox.id))
				.then((rows) => rows.filter((row) => !row.disabled).map(({ disabled: _disabled, ...row }) => row))
		: [];
	return NextResponse.json(
		{ ...state, isShared: auth.isShared, members },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	await ensureTables(env.DB);
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid assignment" }, { status: 400 });
	const auth = await authorizeThread(env, request, parsed.data.threadId);
	if ("error" in auth) return auth.error;
	if (!auth.isShared) {
		return NextResponse.json({ error: "Assignments are only available in shared mailboxes" }, { status: 400 });
	}

	const now = Date.now();
	const existing = await env.DB
		.prepare(`SELECT thread_id FROM ep_thread_assignments WHERE thread_id = ? LIMIT 1`)
		.bind(parsed.data.threadId)
		.first<{ thread_id: string }>();
	if (existing) {
		await env.DB
			.prepare(`UPDATE ep_thread_assignments SET assignee_user_id = ?, status = ?, updated_by = ?, updated_at = ? WHERE thread_id = ?`)
			.bind(parsed.data.assigneeUserId ?? null, parsed.data.status, auth.user.id, now, parsed.data.threadId)
			.run();
	} else {
		await env.DB
			.prepare(`INSERT INTO ep_thread_assignments (thread_id, assignee_user_id, status, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)`)
			.bind(parsed.data.threadId, parsed.data.assigneeUserId ?? null, parsed.data.status, auth.user.id, now)
			.run();
	}
	return NextResponse.json({ ...(await readState(env, parsed.data.threadId, auth.user.id)), isShared: true });
}

/** Heartbeat for collision detection; returns who else is in the thread. */
export async function POST(request: Request) {
	const env = getEnv();
	await ensureTables(env.DB);
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = presenceSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid presence" }, { status: 400 });
	const auth = await authorizeThread(env, request, parsed.data.threadId);
	if ("error" in auth) return auth.error;
	await env.DB
		.prepare(
			`INSERT INTO ep_thread_presence (thread_id, user_id, activity, updated_at) VALUES (?, ?, ?, ?)
			 ON CONFLICT(thread_id, user_id) DO UPDATE SET activity = excluded.activity, updated_at = excluded.updated_at`,
		)
		.bind(parsed.data.threadId, auth.user.id, parsed.data.activity, Date.now())
		.run();
	const state = await readState(env, parsed.data.threadId, auth.user.id);
	return NextResponse.json({ presence: state.presence, assignment: state.assignment, isShared: auth.isShared });
}
