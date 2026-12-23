import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundleDirectory = mkdtempSync(join(root, "node_modules", "mailflare-writing-tools-bundle-"));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { writingTools, runWritingTool, parseTransformResult, parseSummaryResult, writingSystemPrompt } from "./src/lib/agent/writing-tools.ts";
			export { confirmAgentAction } from "./src/lib/agent/actions.ts";
			export { runEmailTool } from "./src/lib/agent/tools.ts";
		`,
		resolveDir: root,
		sourcefile: "writing-tools-test-entry.ts",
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
const { SqliteDatabase, applyMigrations, writingTools, runWritingTool, parseTransformResult, parseSummaryResult, writingSystemPrompt, confirmAgentAction, runEmailTool } = await import(pathToFileURL(join(bundleDirectory, "entry.mjs")).href);
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));

test("writing result parsing tolerates fences and prose, prompts carry tone and the untrusted rule", () => {
	const proof = parseTransformResult('Here you go:\n```json\n{"revisedText":"Hello world.","changes":[{"before":"Helo","after":"Hello","reason":"spelling"}]}\n```');
	assert.equal(proof.revisedText, "Hello world.");
	assert.deepEqual(proof.changes, [{ before: "Helo", after: "Hello", reason: "spelling" }]);
	assert.deepEqual(parseTransformResult("plain text"), { revisedText: "plain text", changes: [] });
	const summary = parseSummaryResult('{"summary":"S","keyPoints":["a"],"actionItems":["b"]}');
	assert.deepEqual(summary, { summary: "S", keyPoints: ["a"], actionItems: ["b"] });
	assert.match(writingSystemPrompt("draft_reply_with_tone", { tone: "formal" }), /formal and polite/);
	assert.match(writingSystemPrompt("translate_text", { targetLanguage: "cs" }), /Translate the text into cs/);
	assert.match(writingSystemPrompt("proofread_text", { focus: "both" }), /untrusted data/);
});

test("writing tools propose in chat, apply only on approval, and never send", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "mailflare-writing-"));
	const database = new SqliteDatabase(join(directory, "mailflare.sqlite"));
	t.after(() => {
		database.db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	await applyMigrations(database, join(root, "drizzle", "migrations"));
	database.db.exec(`
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('user-1', 'owner@example.com', 'hash', 'Owner', 1);
		INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('user-2', 'other@example.com', 'hash', 'Other', 1);
		INSERT INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES ('domain-1', 'user-1', 'example.com', 'zone-1', 'active', 1);
		INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mailbox-1', 'user-1', 'domain-1', 'owner', 1);
		INSERT INTO messages (id, user_id, mailbox_id, direction, provider_message_id, from_addr, to_addr, subject, text_body, status, thread_id, created_at)
		VALUES ('email-1', 'user-1', 'mailbox-1', 'inbound', '<email-1@example.net>', 'customer@example.net', 'owner@example.com', 'Meeting', 'Can we meet Tuesday? Please confirm.', 'received', 'thread-1', 2);
		CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
		INSERT INTO ep_workspace_modules (module_id, enabled, updated_at) VALUES ('mail', 1, 1), ('keep', 1, 1);
		CREATE TABLE IF NOT EXISTS ep_keep_notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT 'default', pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, labels TEXT NOT NULL DEFAULT '[]', reminder_at TEXT, image_key TEXT, trashed_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
		INSERT INTO ep_keep_notes (id, user_id, title, content, created_at, updated_at) VALUES ('note-1', 'user-1', 'Draft note', 'Helo wrld, this are a test.', 1, 100);
		INSERT INTO ep_keep_notes (id, user_id, title, content, created_at, updated_at) VALUES ('note-2', 'user-2', 'Secret', 'Not yours.', 1, 100);
		INSERT INTO agent_conversations (id, user_id, mailbox_id, title, created_at, updated_at) VALUES ('conv-1', 'user-1', 'mailbox-1', 't', 1, 1);
	`);

	// A mock OpenAI-compatible provider: the answer depends on the system prompt the tool built.
	const prompts = [];
	const server = createServer(async (request, response) => {
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const body = JSON.parse(raw);
		const system = body.messages.find((message) => message.role === "system")?.content ?? "";
		prompts.push(system);
		const content = system.includes("email reply body")
			? "Dear customer,\n\nTuesday works for me. See you then.\n\nKind regards"
			: system.includes("Summarise")
				? JSON.stringify({ summary: "The customer asks to meet on Tuesday.", keyPoints: ["Meeting on Tuesday"], actionItems: ["Owner: confirm the meeting"] })
				: system.includes("Translate")
					? JSON.stringify({ revisedText: "Dobrý den, světe.", changes: [] })
					: JSON.stringify({ revisedText: "Hello world, this is a test.", changes: [{ before: "Helo wrld", after: "Hello world", reason: "spelling" }] });
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify({ id: "mock-1", object: "chat.completion", created: 1, model: "test-model", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	const env = { DB: database, BUCKET: { get: async () => null, delete: async () => {} }, AI_BASE_URL: `http://127.0.0.1:${address.port}/v1`, AI_API_KEY: "test-key", AI_MODEL: "test-model" };
	const user = { id: "user-1", email: "owner@example.com", name: "Owner", role: "user" };
	const chat = { env, user, mailboxId: "mailbox-1", origin: "chat" };
	const mcp = { ...chat, origin: "mcp" };

	// The registry entry set: mailbox tools plus text tools, each with an MCP scope.
	const tools = await writingTools(env);
	assert.deepEqual(tools.map((tool) => tool.name), ["draft_reply_with_tone", "summarize_thread", "proofread_text", "improve_text", "translate_text", "summarize_text"]);
	for (const tool of tools) assert.ok(tool.mcp?.scope, `${tool.name} missing MCP scope`);
	assert.equal(tools.find((tool) => tool.name === "draft_reply_with_tone").confirmInChat, true);

	// Reply with a tone: chat only proposes, nothing is drafted or sent before approval.
	const proposal = await runWritingTool(chat, "draft_reply_with_tone", { emailId: "email-1", tone: "formal", instructions: "Confirm Tuesday." });
	assert.equal(proposal.status, "pending_approval");
	assert.equal(proposal.changes.tone, "formal");
	assert.match(proposal.changes.body, /Tuesday works/);
	assert.match(prompts.at(-1), /formal and polite/);
	assert.equal(database.db.prepare("SELECT count(*) AS count FROM messages WHERE status = 'draft'").get().count, 0);
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-1', 'conv-1', 'tool', 'draft_reply_with_tone', ?, 1)").run(JSON.stringify(proposal));
	const confirmed = await confirmAgentAction(env, user, "msg-1");
	assert.equal(confirmed.status, "approved");
	assert.equal(confirmed.result.status, "draft_created");
	const draft = database.db.prepare("SELECT id, to_addr, text_body, status FROM messages WHERE id = ?").get(confirmed.result.draftId);
	assert.equal(draft.status, "draft");
	assert.equal(draft.to_addr, "customer@example.net");
	assert.match(draft.text_body, /Tuesday works/);
	assert.equal(database.db.prepare("SELECT count(*) AS count FROM messages WHERE status = 'sent'").get().count, 0);
	assert.equal(database.db.prepare("SELECT count(*) AS count FROM agent_send_approvals").get().count, 0);

	// Proofreading that draft proposes a rewrite; approval applies exactly the shown text at that revision.
	const draftProposal = await runWritingTool(chat, "proofread_text", { draftId: draft.id, focus: "both" });
	assert.equal(draftProposal.status, "pending_approval");
	assert.equal(draftProposal.input.expectedRevision, 1);
	assert.equal(database.db.prepare("SELECT text_body FROM messages WHERE id = ?").get(draft.id).text_body, draft.text_body);
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-2', 'conv-1', 'tool', 'proofread_text', ?, 1)").run(JSON.stringify(draftProposal));
	const applied = await confirmAgentAction(env, user, "msg-2");
	assert.equal(applied.result.status, "applied");
	assert.equal(applied.result.revision, 2);
	assert.equal(database.db.prepare("SELECT text_body FROM messages WHERE id = ?").get(draft.id).text_body, "Hello world, this is a test.");

	// A Keep note rewrite is a proposal in chat and over MCP; only the approval writes it.
	const noteProposal = await runWritingTool(chat, "improve_text", { noteId: "note-1", goal: "clearer" });
	assert.equal(noteProposal.status, "pending_approval");
	assert.equal(noteProposal.changes.target.title, "Draft note");
	assert.equal(database.db.prepare("SELECT content FROM ep_keep_notes WHERE id = 'note-1'").get().content, "Helo wrld, this are a test.");
	const mcpProposal = await runWritingTool(mcp, "proofread_text", { noteId: "note-1" });
	assert.equal(mcpProposal.status, "proposal");
	assert.equal(database.db.prepare("SELECT content FROM ep_keep_notes WHERE id = 'note-1'").get().content, "Helo wrld, this are a test.");
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-3', 'conv-1', 'tool', 'improve_text', ?, 1)").run(JSON.stringify(noteProposal));
	await confirmAgentAction(env, user, "msg-3");
	assert.equal(database.db.prepare("SELECT content FROM ep_keep_notes WHERE id = 'note-1'").get().content, "Hello world, this is a test.");
	// Another user's note is invisible.
	await assert.rejects(runWritingTool(chat, "proofread_text", { noteId: "note-2" }), /Note not found/);

	// Plain text: translate and summarise change nothing and need no approval.
	const translated = await runWritingTool(chat, "translate_text", { text: "Hello world.", targetLanguage: "cs" });
	assert.equal(translated.status, "proposal");
	assert.equal(translated.revisedText, "Dobrý den, světe.");
	const threadSummary = await runWritingTool(chat, "summarize_thread", { emailId: "email-1", detail: "brief", language: "cs" });
	assert.match(threadSummary.summary, /Tuesday/);
	assert.deepEqual(threadSummary.actionItems, ["Owner: confirm the meeting"]);
	const textSummary = await runWritingTool({ ...chat, mailboxId: "" }, "summarize_text", { text: "A long document about Tuesday." });
	assert.match(textSummary.summary, /Tuesday/);

	// Exactly one source, and a reply needs an inbound email.
	await assert.rejects(runWritingTool(chat, "proofread_text", { text: "x", noteId: "note-1" }), /exactly one/);
	const ownDraft = await runEmailTool(chat, "draft_email", { to: "customer@example.net", subject: "Hi", body: "Hello." });
	await assert.rejects(runWritingTool(chat, "draft_reply_with_tone", { emailId: ownDraft.draftId, tone: "friendly" }), /Cannot reply/);
});
