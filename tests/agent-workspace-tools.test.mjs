import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundleDirectory = mkdtempSync(join(root, "node_modules", "mailflare-workspace-tools-bundle-"));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { workspaceTools } from "./src/lib/tools/workspace-tools.ts";
			export { driveTools } from "./packages/plugin-app-drive/src/tools/index.ts";
			export { contactTools } from "./packages/plugin-app-contacts/src/tools/index.ts";
			export { confirmAgentAction } from "./src/lib/agent/actions.ts";
		`,
		resolveDir: root,
		sourcefile: "workspace-tools-test-entry.ts",
	},
	outfile: join(bundleDirectory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	tsconfig: join(root, "tsconfig.json"),
	packages: "external",
	alias: {
		"next/headers": "next/headers.js",
		"next/server": "next/server.js",
		"cloudflare:workers": "./server/runtime/cloudflare-workers.ts",
	},
	logLevel: "silent",
});
const { SqliteDatabase, applyMigrations, workspaceTools, driveTools, contactTools, confirmAgentAction } = await import(pathToFileURL(join(bundleDirectory, "entry.mjs")).href);
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));

test("workspace, drive and contact tools share the registry rules: module gating, ownership, chat confirmation", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "mailflare-workspace-tools-"));
	const database = new SqliteDatabase(join(directory, "mailflare.sqlite"));
	t.after(() => {
		database.db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	await applyMigrations(database, join(root, "drizzle", "migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('user-1', 'owner@example.com', 'hash', 'Owner', 1);
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('user-2', 'other@example.com', 'hash', 'Other', 1);
		CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
		INSERT INTO ep_workspace_modules (module_id, enabled, updated_at) VALUES ('keep', 1, 1), ('tasks', 1, 1), ('forms', 1, 1), ('chat', 0, 1);
		INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, content_type, created_at, updated_at)
		VALUES ('drv-1', 'user-1', NULL, 'file', 'report.pdf', 10, 'application/pdf', 1, 1);
		INSERT INTO drive_items (id, owner_id, parent_id, kind, name, size, content_type, created_at, updated_at)
		VALUES ('drv-2', 'user-2', NULL, 'file', 'secret.pdf', 10, 'application/pdf', 1, 1);
	`);
	const env = { DB: database };
	const user = { id: "user-1", email: "owner@example.com", name: "Owner", role: "user", driveEnabled: true, calendarEnabled: true };
	const chat = { env, user, mailboxId: "", origin: "chat" };
	const direct = { ...chat, origin: "mcp" };

	// Only enabled modules contribute tools; chat is off.
	const tools = await workspaceTools(env);
	const names = tools.map((tool) => tool.name);
	assert.ok(names.includes("list_notes") && names.includes("list_tasks") && names.includes("list_forms"));
	assert.ok(!names.includes("list_chat_rooms"), `disabled chat module leaked tools: ${names}`);
	const byName = Object.fromEntries([...tools, ...driveTools, ...contactTools].map((tool) => [tool.name, tool]));
	// Every new tool is offered on both surfaces from the one definition.
	for (const tool of Object.values(byName)) assert.ok(tool.mcp?.scope, `${tool.name} missing MCP scope`);

	// Keep: create, list, delete only as a chat proposal, then confirmed through confirmAgentAction.
	const created = await byName.create_note.run(chat, { title: "Shopping", content: "milk" });
	assert.equal(created.note.title, "Shopping");
	assert.equal((await byName.list_notes.run(chat, { query: "milk" })).notes.length, 1);
	const proposal = await byName.delete_note.run(chat, { noteId: created.note.id });
	assert.equal(proposal.status, "pending_approval");
	assert.ok(database.db.prepare("SELECT id FROM ep_keep_notes WHERE id = ?").get(created.note.id));
	database.db.exec(`
		INSERT INTO agent_conversations (id, user_id, mailbox_id, title, created_at, updated_at) VALUES ('conv-1', 'user-1', NULL, 't', 1, 1);
	`);
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-1', 'conv-1', 'tool', 'delete_note', ?, 1)")
		.run(JSON.stringify(proposal));
	const confirmed = await confirmAgentAction(env, user, "msg-1");
	assert.equal(confirmed.status, "approved");
	assert.equal(database.db.prepare("SELECT id FROM ep_keep_notes WHERE id = ?").get(created.note.id), undefined);

	// Tasks and forms round-trip; another user's rows stay invisible.
	const task = await byName.create_task.run(direct, { title: "Ship it", listName: "Work", dueDate: "2026-12-20" });
	assert.equal(task.task.listName, "Work");
	assert.equal((await byName.list_tasks.run(direct, {})).tasks.length, 1);
	const form = await byName.create_form.run(direct, { title: "Survey", fields: [{ id: "q1", type: "short_text", label: "Name?", required: true }] });
	assert.equal((await byName.list_forms.run(direct, {})).forms[0].responseCount, 0);
	await assert.rejects(byName.get_form_responses.run({ ...direct, user: { ...user, id: "user-2" } }, { formId: form.form.id }), /Form not found/);

	// Drive: own items only, trash is a chat proposal, restore works.
	assert.deepEqual((await byName.search_drive.run(direct, { query: "pdf" })).items.map((item) => item.id), ["drv-1"]);
	const folder = await byName.create_drive_folder.run(direct, { name: "Docs" });
	await byName.move_drive_item.run(direct, { itemId: "drv-1", parentId: folder.item.id });
	const trashProposal = await byName.trash_drive_item.run(chat, { itemId: "drv-1" });
	assert.equal(trashProposal.status, "pending_approval");
	assert.equal(database.db.prepare("SELECT trashed_at FROM drive_items WHERE id = 'drv-1'").get().trashed_at, null);
	await byName.trash_drive_item.run(direct, { itemId: "drv-1" });
	assert.ok(database.db.prepare("SELECT trashed_at FROM drive_items WHERE id = 'drv-1'").get().trashed_at);
	await byName.restore_drive_item.run(direct, { itemId: "drv-1" });
	assert.equal(database.db.prepare("SELECT trashed_at FROM drive_items WHERE id = 'drv-1'").get().trashed_at, null);
	await assert.rejects(byName.trash_drive_item.run(direct, { itemId: "drv-2" }), /not found or not editable/);

	// Contacts: create + search + delete proposal.
	const contact = await byName.create_contact.run(direct, { email: "Ada@Example.com", name: "Ada" });
	assert.equal(contact.status, "created");
	assert.equal((await byName.search_contacts.run(direct, { query: "ada" })).contacts[0].email, "ada@example.com");
	assert.equal((await byName.delete_contact.run(chat, { contactId: contact.contact.id })).status, "pending_approval");
	await byName.delete_contact.run(direct, { contactId: contact.contact.id });
	assert.equal((await byName.search_contacts.run(direct, { query: "ada" })).contacts.length, 0);
});
