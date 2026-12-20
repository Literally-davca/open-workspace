import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
	accessibleChatRoom,
	chatReactionsFor,
	chatThreadError,
	chatThreadsAllowed,
	ensureChatTables,
	groupChatReactions,
	isValidReactionEmoji,
	toggleChatReaction,
} from "../src/lib/workspace/chat.ts";
import { getMessageActionPatch } from "../src/lib/messages/actions/definitions.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** D1-shaped wrapper over node:sqlite, enough for the chat tables. */
function fakeDb() {
	const sqlite = new DatabaseSync(":memory:");
	return {
		sqlite,
		prepare(sql) {
			let params = [];
			const statement = {
				bind(...values) {
					params = values;
					return statement;
				},
				async run() {
					const result = sqlite.prepare(sql).run(...params);
					return { success: true, meta: { changes: Number(result.changes) } };
				},
				async first() {
					return sqlite.prepare(sql).get(...params) ?? null;
				},
				async all() {
					return { results: sqlite.prepare(sql).all(...params) };
				},
			};
			return statement;
		},
	};
}

async function seededChat() {
	const db = fakeDb();
	await ensureChatTables(db);
	const insertRoom = db.sqlite.prepare(
		"INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES (?, ?, ?, '', 'u1', 1)",
	);
	insertRoom.run("space1", "space", "general");
	insertRoom.run("dm1", "dm", "Bob");
	const insertMember = db.sqlite.prepare("INSERT INTO ep_chat_members (room_id, user_id, joined_at) VALUES (?, ?, 1)");
	insertMember.run("dm1", "u1");
	insertMember.run("dm1", "u2");
	const insertMessage = db.sqlite.prepare(
		"INSERT INTO ep_chat_messages (id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
	);
	insertMessage.run("m1", "space1", null, "u1", "Alice", "hello", 10);
	insertMessage.run("m2", "space1", "m1", "u2", "Bob", "reply", 20);
	insertMessage.run("m3", "dm1", null, "u2", "Bob", "hi", 30);
	return db;
}

test("reactions toggle on and off and report who reacted", async () => {
	const db = await seededChat();
	const first = await toggleChatReaction(db, { messageId: "m1", userId: "u1", userName: "Alice", emoji: "👍" });
	assert.equal(first.reacted, true);
	assert.deepEqual(first.reactions, [{ emoji: "👍", count: 1, userIds: ["u1"], userNames: ["Alice"], mine: true }]);

	await toggleChatReaction(db, { messageId: "m1", userId: "u2", userName: "Bob", emoji: "👍" });
	await toggleChatReaction(db, { messageId: "m3", userId: "u1", userName: "Alice", emoji: "❤️" });
	const grouped = await chatReactionsFor(db, ["m1", "m3"], "u2");
	assert.equal(grouped.get("m1")[0].count, 2);
	assert.deepEqual(grouped.get("m1")[0].userNames, ["Alice", "Bob"]);
	assert.equal(grouped.get("m1")[0].mine, true);
	assert.equal(grouped.get("m3")[0].mine, false);

	const off = await toggleChatReaction(db, { messageId: "m1", userId: "u1", userName: "Alice", emoji: "👍" });
	assert.equal(off.reacted, false);
	assert.equal(off.reactions[0].count, 1);
});

test("only a single emoji is a valid reaction", () => {
	for (const ok of ["👍", "❤️", "🎉", "👍🏽"]) assert.equal(isValidReactionEmoji(ok), true, ok);
	for (const bad of ["", "hello", "👍👍 ok", "a👍", "1", " ", null, 42]) assert.equal(isValidReactionEmoji(bad), false, String(bad));
});

test("groupChatReactions keeps emoji order and marks mine", () => {
	const grouped = groupChatReactions(
		[
			{ message_id: "m", user_id: "u2", user_name: "Bob", emoji: "🎉" },
			{ message_id: "m", user_id: "u1", user_name: "Alice", emoji: "👍" },
			{ message_id: "m", user_id: "u1", user_name: "Alice", emoji: "🎉" },
		],
		"u1",
	);
	assert.deepEqual(grouped.get("m").map((r) => [r.emoji, r.count, r.mine]), [["🎉", 2, true], ["👍", 1, true]]);
});

test("threads are spaces-only, never nested, never cross-room", async () => {
	const db = await seededChat();
	assert.equal(chatThreadsAllowed("space"), true);
	assert.equal(chatThreadsAllowed("dm"), false);
	const space = await accessibleChatRoom(db, "space1", "u9");
	const dm = await accessibleChatRoom(db, "dm1", "u1");
	assert.equal(await chatThreadError(db, space, "m1"), null);
	assert.equal(await chatThreadError(db, dm, "m3"), "threads_not_allowed");
	assert.equal(await chatThreadError(db, space, "m2"), "thread_not_found"); // a reply cannot start a thread
	assert.equal(await chatThreadError(db, space, "m3"), "thread_not_found"); // parent lives in another room
	assert.equal(await chatThreadError(db, space, "missing"), "thread_not_found");
	assert.equal(await accessibleChatRoom(db, "dm1", "u9"), null); // DM stays members-only
});

test("snooze patch hides until the chosen time and returns unread", () => {
	const future = new Date(Date.now() + 86_400_000).toISOString();
	const inbound = { id: "m", mailboxId: "mb", direction: "inbound", status: "received", read: true, starred: false, folderId: null, snoozedUntil: null };
	const { patch } = getMessageActionPatch("snooze", { snoozedUntil: future }, inbound);
	assert.equal(patch.read, false);
	assert.ok(patch.snoozedUntil > new Date().toISOString());
	assert.equal(getMessageActionPatch("snooze", { snoozedUntil: future }, { ...inbound, direction: "outbound" }).patch, undefined);
	assert.equal(getMessageActionPatch("snooze", { snoozedUntil: "2000-01-01T00:00:00Z" }, inbound).patch, undefined);
	assert.deepEqual(getMessageActionPatch("unsnooze", {}, inbound).patch, { snoozedUntil: null });
});

test("snooze expands to the whole thread in the action service and the legacy route", () => {
	const service = read("src/lib/messages/actions/service.ts");
	assert.match(service, /expandSnoozeToThreads/);
	assert.match(service, /action === "snooze" \|\| action === "unsnooze"/);
	assert.match(service, /eq\(messages\.threadId, threadId\)/);
	const route = read("packages/plugin-app-email/src/routes/messages/[messageId]/snooze/route.ts");
	assert.match(route, /eq\(messages\.threadId, message\.threadId\)/);
	assert.match(route, /read: false/);
	// A new reply wakes the snoozed thread back into the inbox.
	assert.match(read("src/lib/email/inbound.ts"), /wakes a snoozed conversation/);
});

test("scheduled send: assistant can read, cancel and reschedule with chat confirmation", () => {
	const tools = read("packages/plugin-app-email/src/tools/conversation-tools.ts");
	for (const name of ["get_scheduled_send", "cancel_scheduled_send", "reschedule_scheduled_send"]) {
		assert.match(tools, new RegExp(`name: "${name}"`));
	}
	assert.match(tools, /rescheduleScheduledSend\(db, messageId, when\)/);
	assert.match(tools, /enqueueOutboundJob\(context\.env, jobId, messageId, when\)/);
	assert.match(tools, /pending_approval/);
	const utils = read("src/components/agent/utils.ts");
	assert.match(utils, /"cancel_scheduled_send", "reschedule_scheduled_send"/);
	assert.match(utils, /"react_to_chat_message"/);
});

test("chat routes gate on the module, validate threads and carry counts + reactions", () => {
	const messages = read("src/app/api/workspace/chat/messages/route.ts");
	assert.match(messages, /isWorkspaceModuleEnabled\(env\.DB, "chat"\)/);
	assert.match(messages, /Threads are only available in spaces/);
	assert.match(messages, /reply_count/);
	assert.match(messages, /chatReactionsFor/);
	const reactions = read("src/app/api/workspace/chat/reactions/route.ts");
	assert.match(reactions, /isWorkspaceModuleEnabled\(env\.DB, "chat"\)/);
	assert.match(reactions, /accessibleChatRoom/);
	assert.match(reactions, /toggleChatReaction/);
	const page = read("src/app/chat/page.tsx");
	assert.match(page, /chat\.thread\.replies/);
	assert.match(page, /\/api\/workspace\/chat\/reactions/);
	assert.match(page, /activeRoom\?\.kind === "space"/);
});

test("reactions table ships in all three dialects and the backup lists", () => {
	for (const path of [
		"drizzle/migrations/0140_ep_chat_reactions.sql",
		"drizzle/migrations-pg/0064_ep_chat_reactions.sql",
		"drizzle/migrations-mysql/0064_ep_chat_reactions.sql",
	]) {
		assert.match(read(path), /CREATE TABLE IF NOT EXISTS ep_chat_reactions/, path);
	}
	for (const bundle of ["src/lib/migrations/bundle.json", "src/lib/migrations/bundle-postgres.json", "src/lib/migrations/bundle-mysql.json"]) {
		assert.match(read(bundle), /ep_chat_reactions/, bundle);
	}
	assert.match(read("src/lib/backups/tables.ts"), /"ep_chat_messages", "ep_chat_reactions"/);
	assert.match(read("src/lib/backups/table-groups.ts"), /"ep_chat_messages", "ep_chat_reactions"/);
});

test("thread and reaction strings exist in English and Czech", () => {
	const en = JSON.parse(read("src/lib/i18n/en.json"));
	const cs = JSON.parse(read("public/locales/cs.json"));
	for (const key of Object.keys(en).filter((k) => k.startsWith("chat.thread.") || k.startsWith("chat.reaction."))) {
		assert.ok(cs[key], `missing cs ${key}`);
	}
	assert.ok(cs["snooze.tomorrow"] && cs["snooze.nextWeek"] && cs["snooze.description"]);
});
