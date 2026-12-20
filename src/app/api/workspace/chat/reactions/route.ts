import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { accessibleChatRoom, ensureChatTables, isValidReactionEmoji, toggleChatReaction } from "@/lib/workspace/chat";

const toggleReactionSchema = z.object({
	messageId: z.string().min(1).max(191),
	emoji: z.string().refine(isValidReactionEmoji, { message: "emoji must be a single emoji" }),
});

/**
 * Toggles the caller's emoji reaction on a chat message. Reactions work in
 * spaces, direct messages and inside threads; posting an emoji the caller
 * already used removes it. The response carries the message's full
 * reaction list (who reacted included) so the UI can repaint the chips.
 */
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
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = toggleReactionSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid reaction" }, { status: 400 });

	const message = await env.DB
		.prepare(`SELECT id, room_id FROM ep_chat_messages WHERE id = ? LIMIT 1`)
		.bind(parsed.data.messageId)
		.first<{ id: string; room_id: string }>();
	// A message in a room the caller cannot read is reported as missing,
	// exactly like the messages endpoint reports an inaccessible room.
	if (!message || !(await accessibleChatRoom(env.DB, message.room_id, user.id))) {
		return NextResponse.json({ error: "Message not found" }, { status: 404 });
	}

	const result = await toggleChatReaction(env.DB, {
		messageId: message.id,
		userId: user.id,
		userName: user.name || user.email,
		emoji: parsed.data.emoji,
	});
	return NextResponse.json({ messageId: message.id, ...result });
}
