import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { GuardBlockedError, enforceGuardText } from "@/lib/guard/enforce";
import { accessibleChatRoom, chatReactionsFor, chatThreadError, ensureChatTables } from "@/lib/workspace/chat";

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
	await ensureChatTables(env.DB);

	const url = new URL(request.url);
	const roomId = url.searchParams.get("roomId")?.trim();
	const threadId = url.searchParams.get("threadId")?.trim();
	if (!roomId) return NextResponse.json({ error: "roomId is required" }, { status: 400 });
	const room = await accessibleChatRoom(env.DB, roomId, user.id);
	if (!room) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (threadId) {
		const threadError = await chatThreadError(env.DB, room, threadId);
		if (threadError === "threads_not_allowed") {
			return NextResponse.json({ error: "Threads are only available in spaces" }, { status: 400 });
		}
		if (threadError) return NextResponse.json({ error: "Thread not found" }, { status: 404 });
	}

	const { results } = threadId
		? await env.DB
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at, (SELECT COUNT(*) FROM ep_chat_messages r WHERE r.thread_id = ep_chat_messages.id) AS reply_count
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id = ?
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId, threadId)
				.all<{ id: string; room_id: string; thread_id: string | null; user_id: string; author_name: string; body: string; attachment_url: string | null; created_at: number; reply_count: number }>()
		: await env.DB
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at, (SELECT COUNT(*) FROM ep_chat_messages r WHERE r.thread_id = ep_chat_messages.id) AS reply_count
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id IS NULL
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId)
				.all<{ id: string; room_id: string; thread_id: string | null; user_id: string; author_name: string; body: string; attachment_url: string | null; created_at: number; reply_count: number }>();

	const ordered = [...(results ?? [])].reverse();
	const reactions = await chatReactionsFor(env.DB, ordered.map((m) => m.id), user.id);
	return NextResponse.json(
		{
			messages: ordered.map((m) => ({
				id: m.id,
				roomId: m.room_id,
				threadId: m.thread_id,
				userId: m.user_id,
				authorName: m.author_name,
				body: m.body,
				attachmentUrl: m.attachment_url,
				canDelete: m.user_id === user.id,
				createdAt: Number(m.created_at),
				replyCount: Number(m.reply_count ?? 0),
				reactions: reactions.get(m.id) ?? [],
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
	await ensureChatTables(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = postMessageSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid message" }, { status: 400 });
	const room = await accessibleChatRoom(env.DB, parsed.data.roomId, user.id);
	if (!room) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (parsed.data.threadId) {
		const threadError = await chatThreadError(env.DB, room, parsed.data.threadId);
		if (threadError === "threads_not_allowed") {
			return NextResponse.json({ error: "Threads are only available in spaces" }, { status: 400 });
		}
		if (threadError) return NextResponse.json({ error: "Thread not found" }, { status: 404 });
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
				replyCount: 0,
				reactions: [],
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
	await ensureChatTables(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
	const own = await env.DB.prepare(`SELECT id FROM ep_chat_messages WHERE id = ? AND user_id = ? LIMIT 1`).bind(id, user.id).first<{ id: string }>();
	if (!own) {
		return NextResponse.json({ error: "Message not found" }, { status: 404 });
	}
	// Deleting a thread parent takes its replies with it; reactions on any
	// of them go too, so nothing is left pointing at a missing message.
	await env.DB.prepare(`DELETE FROM ep_chat_reactions WHERE message_id = ? OR message_id IN (SELECT id FROM ep_chat_messages WHERE thread_id = ?)`).bind(id, id).run();
	await env.DB.prepare(`DELETE FROM ep_chat_messages WHERE thread_id = ?`).bind(id).run();
	await env.DB.prepare(`DELETE FROM ep_chat_messages WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
	return NextResponse.json({ ok: true });
}
