import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
	accessibleChatRoom,
	canDeleteChatRoom,
	deleteChatRoom,
	ensureChatTables,
	ensureGeneralChatSpace,
	listChatMessages,
} from "../src/lib/workspace/chat.ts";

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
	const room = db.sqlite.prepare(
		"INSERT INTO ep_chat_rooms (id, kind, name, description, created_by, created_at) VALUES (?, ?, ?, '', ?, 1)",
	);
	room.run("space-old", "space", "general", "owner");
	room.run("space-new", "space", "fresh", "owner");
	room.run("dm1", "dm", "Bob", "owner");
	const member = db.sqlite.prepare("INSERT INTO ep_chat_members (room_id, user_id, joined_at) VALUES (?, ?, 1)");
	member.run("space-new", "owner");
	member.run("dm1", "owner");
	member.run("dm1", "bob");
	const message = db.sqlite.prepare(
		"INSERT INTO ep_chat_messages (id, room_id, thread_id, user_id, author_name, body, attachment_url, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
	);
	message.run("m1", "space-old", null, "owner", "Owner", "old history", 10);
	message.run("m2", "space-old", "m1", "bob", "Bob", "old reply", 20);
	message.run("m3", "dm1", null, "bob", "Bob", "dm secret", 30);
	db.sqlite
		.prepare("INSERT INTO ep_chat_reactions (message_id, user_id, user_name, emoji, created_at) VALUES ('m1', 'bob', 'Bob', '👍', 40)")
		.run();
	return db;
}

test("a newly created space has no history from other rooms", async () => {
	const db = await seededChat();
	assert.deepEqual(await listChatMessages(db, "space-new"), []);
	const old = await listChatMessages(db, "space-old");
	assert.deepEqual(old.map((m) => m.id), ["m1"]);
	assert.equal(old[0].reply_count, 1);
	assert.deepEqual((await listChatMessages(db, "space-old", "m1")).map((m) => m.id), ["m2"]);
	// A thread id from another room yields nothing in this room.
	assert.deepEqual(await listChatMessages(db, "space-new", "m1"), []);
});

test("DM history stays member-only at the API access check", async () => {
	const db = await seededChat();
	assert.equal(await accessibleChatRoom(db, "dm1", "mallory"), null);
	assert.equal((await accessibleChatRoom(db, "dm1", "bob"))?.id, "dm1");
	assert.equal(await accessibleChatRoom(db, "no-such-room", "owner"), null);
});

test("only the creator or an admin can delete a space, DMs never", async () => {
	const db = await seededChat();
	assert.equal(canDeleteChatRoom({ kind: "space", created_by: "owner" }, { id: "owner", role: "user" }), true);
	assert.equal(canDeleteChatRoom({ kind: "space", created_by: "owner" }, { id: "root", role: "admin" }), true);
	assert.equal(canDeleteChatRoom({ kind: "space", created_by: "owner" }, { id: "bob", role: "user" }), false);
	assert.equal(canDeleteChatRoom({ kind: "dm", created_by: "owner" }, { id: "owner", role: "admin" }), false);

	assert.equal(await deleteChatRoom(db, "space-old", { id: "bob", role: "user" }), "forbidden");
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_messages WHERE room_id = 'space-old'").get().n, 2);
	assert.equal(await deleteChatRoom(db, "dm1", { id: "owner", role: "admin" }), "forbidden");
	assert.equal(await deleteChatRoom(db, "no-such-room", { id: "owner", role: "admin" }), "not_found");
});

test("deleting a space removes its messages, reactions and members only", async () => {
	const db = await seededChat();
	assert.equal(await deleteChatRoom(db, "space-old", { id: "root", role: "admin" }), "deleted");
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_rooms WHERE id = 'space-old'").get().n, 0);
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_messages WHERE room_id = 'space-old'").get().n, 0);
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_reactions").get().n, 0);
	// Other rooms are untouched.
	assert.deepEqual((await listChatMessages(db, "dm1")).map((m) => m.id), ["m3"]);
	assert.equal(await deleteChatRoom(db, "space-new", { id: "owner", role: "user" }), "deleted");
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_members WHERE room_id = 'space-new'").get().n, 0);
});

test("deleting the last space does not resurrect the auto-seeded #general", async () => {
	const db = fakeDb();
	await ensureChatTables(db);
	await ensureGeneralChatSpace(db, "owner");
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_rooms WHERE id = 'room_general'").get().n, 1);
	assert.equal(await deleteChatRoom(db, "room_general", { id: "owner", role: "user" }), "deleted");
	await ensureGeneralChatSpace(db, "owner");
	assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM ep_chat_rooms WHERE kind = 'space'").get().n, 0);
	// The seeded marker itself is not a readable room.
	assert.equal(await accessibleChatRoom(db, "meta_general_seeded", "owner"), null);
});

test("chat page never renders another room's messages and guards stale fetches", () => {
	const page = read("src/app/chat/page.tsx");
	// Render is filtered to the open room, switching clears state, and a
	// fetch that resolves after a switch is dropped.
	assert.match(page, /visibleMessages = activeRoom \? messages\.filter\(\(m\) => m\.roomId === activeRoom\.id\)/);
	assert.match(page, /activeRoomIdRef\.current !== roomId/);
	assert.match(page, /const selectRoom = useCallback/);
	assert.match(page, /selectRoom\(data\.room\)/);
	// Delete is offered only when the API says this user may, behind a confirm.
	assert.match(page, /confirmDestructive\(t\("chat\.deleteSpaceConfirm"/);
	assert.match(page, /activeRoom\?\.canDelete/);
	assert.match(page, /method: "DELETE"/);
});

test("rooms API enforces delete permission server-side", () => {
	const route = read("src/app/api/workspace/chat/rooms/route.ts");
	assert.match(route, /export async function DELETE/);
	assert.match(route, /deleteChatRoom\(env\.DB, id, user\)/);
	assert.match(route, /canDelete: canDeleteChatRoom\(r, user\)/);
	const messages = read("src/app/api/workspace/chat/messages/route.ts");
	assert.match(messages, /accessibleChatRoom\(env\.DB, roomId, user\.id\)/);
	assert.match(messages, /listChatMessages\(env\.DB, roomId, threadId\)/);
});
