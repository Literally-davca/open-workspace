// @ts-expect-error -- Node type stripping in tests needs the explicit extension.
import { ensureOnce } from "../ensure-once.ts";

/*
 * Shared core of the Chat module: room access, thread rules and message
 * reactions. The API routes and the assistant tools both go through here so
 * the rules cannot drift apart:
 *  - threads (replies under a parent message) exist only in spaces, never
 *    in direct messages, and never nest (a reply cannot start a thread);
 *  - reactions work everywhere (spaces, DMs and inside threads), one row
 *    per user + emoji, toggled by posting the same emoji again.
 * Tables are created lazily (CREATE IF NOT EXISTS) like the other ep_*
 * workspace tables; migrations 0140/0064 create them up front.
 */

export type ChatRoomKind = "space" | "dm";
export type ChatRoom = { id: string; kind: ChatRoomKind; name: string };
export type ChatReaction = { emoji: string; count: number; userIds: string[]; userNames: string[]; mine: boolean };
export type ChatReactionRow = { message_id: string; user_id: string; user_name: string; emoji: string };

/** The picker the UI offers; the API accepts any single pictographic emoji. */
export const CHAT_REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "🔥", "✅"] as const;

/**
 * One emoji (optionally with variation selector / skin tone / ZWJ parts),
 * never plain text: letters, digits and spaces are refused so a reaction
 * cannot smuggle words into every reader's message list.
 */
export function isValidReactionEmoji(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const emoji = value.trim();
	if (!emoji || emoji.length > 24 || emoji !== value) return false;
	if (/[\p{L}\p{N}\s]/u.test(emoji)) return false;
	return /\p{Extended_Pictographic}/u.test(emoji);
}

/** Threads are a spaces-only feature; DMs stay a single flat conversation. */
export function chatThreadsAllowed(kind: string): boolean {
	return kind === "space";
}

/** Groups flat reaction rows per message, oldest emoji first, for the UI chips. */
export function groupChatReactions(rows: ChatReactionRow[], currentUserId: string): Map<string, ChatReaction[]> {
	const byMessage = new Map<string, Map<string, ChatReaction>>();
	for (const row of rows) {
		let byEmoji = byMessage.get(row.message_id);
		if (!byEmoji) {
			byEmoji = new Map();
			byMessage.set(row.message_id, byEmoji);
		}
		let reaction = byEmoji.get(row.emoji);
		if (!reaction) {
			reaction = { emoji: row.emoji, count: 0, userIds: [], userNames: [], mine: false };
			byEmoji.set(row.emoji, reaction);
		}
		reaction.count += 1;
		reaction.userIds.push(row.user_id);
		reaction.userNames.push(row.user_name);
		if (row.user_id === currentUserId) reaction.mine = true;
	}
	return new Map([...byMessage].map(([messageId, byEmoji]) => [messageId, [...byEmoji.values()]]));
}

export async function ensureChatTables(db: D1Database): Promise<void> {
	await ensureOnce(db, "ep_chat_tables_v2", async () => {
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_rooms (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL DEFAULT 'space',
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				created_by TEXT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_members (
				room_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				joined_at BIGINT NOT NULL,
				PRIMARY KEY (room_id, user_id)
			)`,
		).run();
		await db.prepare(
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
		).run();
		await db.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_reactions (
				message_id VARCHAR(191) NOT NULL,
				user_id VARCHAR(191) NOT NULL,
				user_name TEXT NOT NULL DEFAULT '',
				emoji VARCHAR(64) NOT NULL,
				created_at BIGINT NOT NULL,
				PRIMARY KEY (message_id, user_id, emoji)
			)`,
		).run();
		// The room poll filters by room and orders by time; thread reply
		// counts group by thread_id. Already-exists errors (MySQL) are ignored.
		await db.prepare(`CREATE INDEX ep_chat_messages_room_created_idx ON ep_chat_messages (room_id, created_at)`).run().catch(() => undefined);
		await db.prepare(`CREATE INDEX ep_chat_messages_thread_idx ON ep_chat_messages (thread_id, created_at)`).run().catch(() => undefined);
		await db.prepare(`CREATE INDEX ep_chat_reactions_message_idx ON ep_chat_reactions (message_id, created_at)`).run().catch(() => undefined);
	});
}

/** The room when the user may read it (any space, or a DM they belong to); null otherwise. */
export async function accessibleChatRoom(db: D1Database, roomId: string, userId: string): Promise<ChatRoom | null> {
	const room = await db
		.prepare(`SELECT id, kind, name FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(roomId)
		.first<{ id: string; kind: string; name: string }>();
	if (!room) return null;
	if (room.kind !== "space") {
		const member = await db
			.prepare(`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
			.bind(roomId, userId)
			.first<{ user_id: string }>();
		if (!member) return null;
	}
	return { id: room.id, kind: room.kind === "dm" ? "dm" : "space", name: room.name };
}

export type ChatThreadParent = { id: string; room_id: string; thread_id: string | null };

/**
 * Why a reply cannot go into this thread, or null when it can. The parent
 * must be a top-level message of the same space: DMs have no threads, a
 * reply cannot start its own thread, and a parent from another room would
 * leak that room's conversation into this one.
 */
export async function chatThreadError(
	db: D1Database,
	room: ChatRoom,
	threadId: string,
): Promise<"threads_not_allowed" | "thread_not_found" | null> {
	if (!chatThreadsAllowed(room.kind)) return "threads_not_allowed";
	const parent = await db
		.prepare(`SELECT id, room_id, thread_id FROM ep_chat_messages WHERE id = ? LIMIT 1`)
		.bind(threadId)
		.first<ChatThreadParent>();
	if (!parent || parent.room_id !== room.id || parent.thread_id !== null) return "thread_not_found";
	return null;
}

/** Reactions for a page of messages, grouped per message id. */
export async function chatReactionsFor(
	db: D1Database,
	messageIds: string[],
	currentUserId: string,
): Promise<Map<string, ChatReaction[]>> {
	if (messageIds.length === 0) return new Map();
	const rows: ChatReactionRow[] = [];
	// Chunked so a full page of messages stays under D1's bound-parameter cap.
	for (let index = 0; index < messageIds.length; index += 80) {
		const chunk = messageIds.slice(index, index + 80);
		const placeholders = chunk.map(() => "?").join(", ");
		const { results } = await db
			.prepare(
				`SELECT message_id, user_id, user_name, emoji FROM ep_chat_reactions
				 WHERE message_id IN (${placeholders}) ORDER BY created_at ASC`,
			)
			.bind(...chunk)
			.all<ChatReactionRow>();
		rows.push(...(results ?? []));
	}
	return groupChatReactions(rows, currentUserId);
}

/**
 * Toggles the user's reaction: posting an emoji they already used removes
 * it. Returns the message's full reaction list after the change.
 */
export async function toggleChatReaction(
	db: D1Database,
	input: { messageId: string; userId: string; userName: string; emoji: string },
): Promise<{ reacted: boolean; reactions: ChatReaction[] }> {
	const existing = await db
		.prepare(`SELECT user_id FROM ep_chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ? LIMIT 1`)
		.bind(input.messageId, input.userId, input.emoji)
		.first<{ user_id: string }>();
	if (existing) {
		await db
			.prepare(`DELETE FROM ep_chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?`)
			.bind(input.messageId, input.userId, input.emoji)
			.run();
	} else {
		await db
			.prepare(
				`INSERT INTO ep_chat_reactions (message_id, user_id, user_name, emoji, created_at) VALUES (?, ?, ?, ?, ?)`,
			)
			.bind(input.messageId, input.userId, input.userName, input.emoji, Date.now())
			.run()
			.catch(() => undefined); // a racing identical toggle already inserted it
	}
	const reactions = await chatReactionsFor(db, [input.messageId], input.userId);
	return { reacted: !existing, reactions: reactions.get(input.messageId) ?? [] };
}

export type ChatMessageRow = {
	id: string;
	room_id: string;
	thread_id: string | null;
	user_id: string;
	author_name: string;
	body: string;
	attachment_url: string | null;
	created_at: number;
	reply_count: number;
};

/**
 * One page of a room's messages, oldest first. The room filter is part of
 * the query itself (never applied by the caller afterwards), so a freshly
 * created space returns an empty list even when other rooms have history.
 * Callers must still check accessibleChatRoom first: this only scopes rows
 * to the room, it does not grant access to it.
 */
export async function listChatMessages(
	db: D1Database,
	roomId: string,
	threadId?: string | null,
): Promise<ChatMessageRow[]> {
	const { results } = threadId
		? await db
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at, (SELECT COUNT(*) FROM ep_chat_messages r WHERE r.thread_id = ep_chat_messages.id) AS reply_count
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id = ?
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId, threadId)
				.all<ChatMessageRow>()
		: await db
				.prepare(
					`SELECT id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at, (SELECT COUNT(*) FROM ep_chat_messages r WHERE r.thread_id = ep_chat_messages.id) AS reply_count
					 FROM ep_chat_messages
					 WHERE room_id = ? AND thread_id IS NULL
					 ORDER BY created_at DESC
					 LIMIT 100`,
				)
				.bind(roomId)
				.all<ChatMessageRow>();
	// Belt and braces: a row from another room must never reach the caller,
	// even if the query above is changed later.
	return [...(results ?? [])].filter((m) => m.room_id === roomId).reverse();
}

/** Only a space's creator or a workspace admin may delete the space. DMs are never deletable here. */
export function canDeleteChatRoom(
	room: { kind: string; created_by: string },
	user: { id: string; role?: string },
): boolean {
	return room.kind === "space" && (room.created_by === user.id || user.role === "admin");
}

/**
 * Deletes a space with its messages, reactions, members and attachment
 * rows. Returns why not instead of throwing so the route can map it to a
 * status code; a forbidden delete leaves everything untouched.
 */
export async function deleteChatRoom(
	db: D1Database,
	roomId: string,
	user: { id: string; role?: string },
): Promise<"deleted" | "not_found" | "forbidden"> {
	const room = await db
		.prepare(`SELECT id, kind, created_by FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(roomId)
		.first<{ id: string; kind: string; created_by: string }>();
	if (!room) return "not_found";
	if (!canDeleteChatRoom(room, user)) return "forbidden";
	await db
		.prepare(`DELETE FROM ep_chat_reactions WHERE message_id IN (SELECT id FROM ep_chat_messages WHERE room_id = ?)`)
		.bind(roomId)
		.run();
	await db.prepare(`DELETE FROM ep_chat_messages WHERE room_id = ?`).bind(roomId).run();
	await db.prepare(`DELETE FROM ep_chat_members WHERE room_id = ?`).bind(roomId).run();
	// Attachment rows live in a lazily created table that may not exist yet;
	// the stored objects themselves are left for storage cleanup.
	await db.prepare(`DELETE FROM ep_chat_attachments WHERE room_id = ?`).bind(roomId).run().catch(() => undefined);
	await db.prepare(`DELETE FROM ep_chat_rooms WHERE id = ?`).bind(roomId).run();
	// Deleting the last space must not resurrect the auto-seeded #general.
	await markChatGeneralSeeded(db, user.id);
	return "deleted";
}

// Marker row (kind 'meta', no members): records that #general was already
// seeded once, without a new table the backup coverage check would reject.
// Every room list/access check treats non-space kinds as member-only, so
// the marker is never listed or readable as a room.
const GENERAL_SEEDED_MARKER_ID = "meta_general_seeded";

async function markChatGeneralSeeded(db: D1Database, userId: string): Promise<void> {
	const existing = await db
		.prepare(`SELECT id FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(GENERAL_SEEDED_MARKER_ID)
		.first<{ id: string }>();
	if (existing) return;
	await db
		.prepare(
			`INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES (?, 'meta', '', '', ?, ?)`,
		)
		.bind(GENERAL_SEEDED_MARKER_ID, userId, Date.now())
		.run()
		.catch(() => undefined); // a concurrent request marked it first
}

/**
 * Seeds #general on a fresh install only. Once any space has existed (or
 * one was deleted), the marker stops the seed from recreating a space the
 * owner/admin deliberately removed.
 */
export async function ensureGeneralChatSpace(db: D1Database, userId: string): Promise<void> {
	const anyRoom = await db.prepare(`SELECT id FROM ep_chat_rooms WHERE kind = 'space' LIMIT 1`).first<{ id: string }>();
	if (anyRoom) {
		await markChatGeneralSeeded(db, userId);
		return;
	}
	const seeded = await db
		.prepare(`SELECT id FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(GENERAL_SEEDED_MARKER_ID)
		.first<{ id: string }>();
	if (seeded) return;
	await db
		.prepare(
			`INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES ('room_general', 'space', 'general', 'Team-wide announcements & chat', ?, ?)`,
		)
		.bind(userId, Date.now())
		.run()
		.catch(() => undefined); // a concurrent first load already seeded it
	await markChatGeneralSeeded(db, userId);
}
