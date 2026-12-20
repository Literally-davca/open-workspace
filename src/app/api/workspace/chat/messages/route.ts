import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureOnce } from "@/lib/ensure-once";
import { GuardBlockedError, enforceGuardText } from "@/lib/guard/enforce";

async function canAccessChatRoom(db: D1Database, roomId: string, userId: string): Promise<boolean> {
	const room = await db
		.prepare(`SELECT id, kind FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(roomId)
		.first<{ id: string; kind: string }>();
	if (!room) return false;
	if (room.kind === "space") return true;
	const member = await db
		.prepare(`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
		.bind(roomId, userId)
		.first<{ user_id: string }>();
	return Boolean(member);
}

async function ensureChatMessagesTable(db: D1Database) {
	await ensureOnce(db, "ep_chat_messages_table", () => createChatMessagesTable(db));
}

async function createChatMessagesTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_messages (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL,
				thread_id TEXT,
				user_id TEXT NOT NULL,
				author_name TEXT NOT NULL,
				body TEXT NOT NULL,
				attachment_url TEXT,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	// The room poll filters by room and orders by time; without this index
	// every poll scans and sorts the room's whole history. Already-exists
	// errors (MySQL) are ignored.
	await db
		.prepare(`CREATE INDEX ep_chat_messages_room_created_idx ON ep_chat_messages (room_id, created_at)`)
		.run()
		.catch(() => undefined);
}

// Attachments are only ever the URLs our own upload endpoints mint.
// Anything else (external URLs, other API paths, javascript:) would be
// rendered as a link/image in every room member's browser.
const ATTACHMENT_URL_PREFIXES = ["/api/workspace/chat/attachments/", "/api/workspace/media/"] as const;

const postMessageSchema = z.object({
	roomId: z.string().min(1),
	threadId: z.string().nullable().optional(),
	body: z.string().trim().min(1).max(8000),
	attachmentUrl: z
		.string()
		.max(500)
		.refine(
			(value) =>
				ATTACHMENT_URL_PREFIXES.some((prefix) => value.startsWith(prefix)) &&
				!/[\s\\]/.test(value) &&
				!value.includes(".."),
			{ message: "attachmentUrl must be a chat attachment or workspace media URL" },
		)
		.nullable()
		.optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatMessagesTable(env.DB);

	const url = new URL(request.url);
	const roomId = url.searchParams.get("roomId")?.trim();
	const threadId = url.searchParams.get("threadId")?.trim();
	if (!roomId) return NextResponse.json({ error: "roomId is required" }, { status: 400 });
	if (!(await canAccessChatRoom(env.DB, roomId, user.id))) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const { results } = threadId
		? await env.DB
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id = ?
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId, threadId)
				.all<{ id: string; room_id: string; thread_id: string | null; user_id: string; author_name: string; body: string; attachment_url: string | null; created_at: number }>()
		: await env.DB
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id IS NULL
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId)
				.all<{ id: string; room_id: string; thread_id: string | null; user_id: string; author_name: string; body: string; attachment_url: string | null; created_at: number }>();

	return NextResponse.json(
		{
			messages: [...(results ?? [])].reverse().map((m) => ({
				id: m.id,
				roomId: m.room_id,
				threadId: m.thread_id,
				userId: m.user_id,
				authorName: m.author_name,
				body: m.body,
				attachmentUrl: m.attachment_url,
				canDelete: m.user_id === user.id,
				createdAt: Number(m.created_at),
			})),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatMessagesTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = postMessageSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid message" }, { status: 400 });
	if (!(await canAccessChatRoom(env.DB, parsed.data.roomId, user.id))) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	// OpenGuard (DLP): no-op while the guard module is off; block/quarantine
	// refuses the post, warn posts and flags guardWarning in the response.
	let guardWarning = false;
	try {
		const guard = await enforceGuardText(env, {
			actor: { id: user.id, email: user.email },
			scope: "chat",
			text: parsed.data.body,
			sourceRef: `chat:${parsed.data.roomId}`,
		});
		guardWarning = guard.decision === "warn";
	} catch (error) {
		if (error instanceof GuardBlockedError) {
			return NextResponse.json({ error: error.message, guard: "blocked" }, { status: 403 });
		}
		throw error;
	}

	const id = newId("cmsg");
	const now = Date.now();
	const authorName = user.name || user.email;
	await env.DB
		.prepare(
			`INSERT INTO ep_chat_messages (id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			parsed.data.roomId,
			parsed.data.threadId ?? null,
			user.id,
			authorName,
			parsed.data.body,
			parsed.data.attachmentUrl ?? null,
			now,
		)
		.run();

	return NextResponse.json(
		{
			...(guardWarning ? { guardWarning: true } : {}),
			message: {
				id,
				roomId: parsed.data.roomId,
				threadId: parsed.data.threadId ?? null,
				userId: user.id,
				authorName,
				body: parsed.data.body,
				attachmentUrl: parsed.data.attachmentUrl ?? null,
				canDelete: true,
				createdAt: now,
			},
		},
		{ status: 201 },
	);
}

export async function DELETE(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "chat"))) {
		return NextResponse.json({ error: "Chat module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureChatMessagesTable(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	const result = await env.DB.prepare(`DELETE FROM ep_chat_messages WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	if (!result.meta?.changes) {
		return NextResponse.json({ error: "Message not found" }, { status: 404 });
	}
	return NextResponse.json({ ok: true });
}
