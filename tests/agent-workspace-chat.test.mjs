import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundleDirectory = mkdtempSync(join(root, "node_modules", "mailflare-agent-workspace-bundle-"));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { createAgentChatStream, listAgentConversations, getAgentChatHistory } from "./src/lib/agent/chat.ts";
			export { createSession } from "./src/lib/auth/session.ts";
			export { POST as postAgentChat } from "./src/app/api/agent/chat/route.ts";
			export { GET as getAgentSettings } from "./src/app/api/agent/settings/route.ts";
			export { GET as getAgentAvailability } from "./src/app/api/agent/availability/utils.ts";
		`,
		resolveDir: root,
		sourcefile: "agent-workspace-test-entry.ts",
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
const { SqliteDatabase, applyMigrations, createAgentChatStream, listAgentConversations, getAgentChatHistory, createSession, postAgentChat, getAgentSettings, getAgentAvailability } = await import(pathToFileURL(join(bundleDirectory, "entry.mjs")).href);
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));

test("assistant chats without a mailbox, and the mailbox-optional migration keeps messages", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "mailflare-agent-workspace-"));
	const database = new SqliteDatabase(join(directory, "mailflare.sqlite"));
	t.after(() => {
		database.db.close();
		rmSync(directory, { recursive: true, force: true });
	});
	await applyMigrations(database, join(root, "drizzle", "migrations"));
	// A user with no domain and no mailbox: the Mail app was never enabled.
	database.db.exec("INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('user-1', 'owner@example.com', 'hash', 'Owner', 1)");

	const server = createServer(async (request, response) => {
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const body = JSON.parse(raw);
		// No email tools may be offered to a mailbox-less chat.
		const toolNames = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
		assert.ok(!toolNames.includes("list_emails"), `email tools leaked into workspace chat: ${toolNames}`);
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		const chunk = (delta, finishReason = null) => response.write(`data: ${JSON.stringify({ id: "mock-1", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
		chunk({ role: "assistant", content: "Hello from the workspace assistant." });
		chunk({}, "stop");
		response.end("data: [DONE]\n\n");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	const env = { DB: database, BUCKET: { get: async () => null, delete: async () => {} }, AI_BASE_URL: `http://127.0.0.1:${address.port}/v1`, AI_API_KEY: "test-key", AI_MODEL: "test-model" };
	const context = { env, user: { id: "user-1", email: "owner@example.com", role: "user" }, mailboxId: "", origin: "chat" };

	const { conversationId, stream } = await createAgentChatStream(context, "Hello");
	const events = (await new Response(stream).text()).trim().split("\n").map((line) => JSON.parse(line));
	assert.ok(events.some((event) => event.type === "text" && event.text.includes("workspace assistant")));
	assert.equal(events.at(-1).type, "done");
	const saved = database.db.prepare("SELECT mailbox_id FROM agent_conversations WHERE id = ?").get(conversationId);
	assert.equal(saved.mailbox_id, null);

	const listed = await listAgentConversations(context);
	assert.deepEqual(listed.map((row) => row.id), [conversationId]);
	const history = await getAgentChatHistory(context, conversationId);
	assert.ok(history.some((row) => row.role === "assistant"));

	// The migration rebuild (0123) must not cascade-delete chat messages when run over existing data.
	const migration = readFileSync(join(root, "drizzle", "migrations", "0123_agent_conversations_mailbox_optional.sql"), "utf8");
	const statements = migration.split(/-->\s*statement-breakpoint/).map((statement) => statement.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean);
	database.db.exec("BEGIN");
	try {
		for (const statement of statements) database.db.exec(statement);
		database.db.exec("COMMIT");
	} catch (error) {
		database.db.exec("ROLLBACK");
		throw error;
	}
	assert.ok(database.db.prepare("SELECT count(*) AS count FROM agent_chat_messages WHERE conversation_id = ?").get(conversationId).count >= 2);
	assert.equal(database.db.prepare("SELECT mailbox_id FROM agent_conversations WHERE id = ?").get(conversationId).mailbox_id, null);

	// Routes: no mailboxId anywhere, and a clear error when no provider is configured.
	globalThis.__mailflareNodeEnv = env;
	t.after(() => { delete globalThis.__mailflareNodeEnv; });
	const token = await createSession(env, "user-1");
	const headers = { Origin: "http://mailflare.local", Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

	const availability = await getAgentAvailability(new Request("http://mailflare.local/api/agent/availability", { headers }));
	assert.deepEqual(await availability.json(), { enabled: true, providerConfigured: true });

	const settings = await getAgentSettings(new Request("http://mailflare.local/api/agent/settings", { headers }));
	assert.equal(settings.status, 200);
	const settingsBody = await settings.json();
	assert.equal(settingsBody.providerConfigured, true);
	assert.equal(settingsBody.settings.mailboxId, "");

	const routeResponse = await postAgentChat(new Request("http://mailflare.local/api/agent/chat", { method: "POST", headers, body: JSON.stringify({ text: "Hello again" }) }));
	assert.equal(routeResponse.status, 200);
	const routeEvents = (await routeResponse.text()).trim().split("\n").map((line) => JSON.parse(line));
	assert.equal(routeEvents.at(-1).type, "done");

	globalThis.__mailflareNodeEnv = { DB: database, BUCKET: env.BUCKET };
	const unconfigured = await postAgentChat(new Request("http://mailflare.local/api/agent/chat", { method: "POST", headers, body: JSON.stringify({ text: "Hello?" }) }));
	assert.equal(unconfigured.status, 503);
	const unconfiguredBody = await unconfigured.json();
	assert.equal(unconfiguredBody.code, "provider_not_configured");
	assert.match(unconfiguredBody.error, /AI provider is not configured/);
});
