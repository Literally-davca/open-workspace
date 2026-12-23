import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundleDirectory = mkdtempSync(join(root, "node_modules", "mailflare-style-choices-bundle-"));
await build({
	stdin: {
		contents: `
			export { SqliteDatabase } from "./server/runtime/sqlite-database.ts";
			export { applyMigrations } from "./server/runtime/migrate.ts";
			export { authoredPart, detectWritingLanguage, learnWritingStyle, listRecipientRules, listWritingProfiles, normalizeRecipient, resolveRecipientRule, saveWritingProfile, upsertRecipientRule, writingStylePrompt } from "./src/lib/agent/writing-style.ts";
			export { answerChoice, createChoice, listChoiceAudit, listPendingChoices, normalizeChoiceOptions } from "./src/lib/agent/choices.ts";
			export { runPersonalizationTool } from "./src/lib/agent/personalization-tools.ts";
			export { adjustWritingProposal, runWritingTool } from "./src/lib/agent/writing-tools.ts";
			export { confirmAgentAction } from "./src/lib/agent/actions.ts";
		`,
		resolveDir: root,
		sourcefile: "style-choices-test-entry.ts",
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
const {
	SqliteDatabase, applyMigrations, authoredPart, detectWritingLanguage, learnWritingStyle,
	listRecipientRules, listWritingProfiles, normalizeRecipient, resolveRecipientRule,
	saveWritingProfile, writingStylePrompt,
	answerChoice, createChoice, listChoiceAudit, listPendingChoices, normalizeChoiceOptions,
	runPersonalizationTool, adjustWritingProposal, runWritingTool, confirmAgentAction,
} = await import(pathToFileURL(join(bundleDirectory, "entry.mjs")).href);
after(() => rmSync(bundleDirectory, { recursive: true, force: true }));

test("recipient rules resolve exact > domain > everyone, authored part strips quotes and signature", () => {
	assert.equal(normalizeRecipient("Petr <Petr@Example.cz>"), "petr@example.cz");
	assert.equal(normalizeRecipient("*@Example.cz"), "*@example.cz");
	assert.equal(normalizeRecipient("not-an-address"), null);
	const rules = [
		{ recipient: "*", addressForm: "vykani" },
		{ recipient: "*@example.cz", addressForm: "neutral" },
		{ recipient: "petr@example.cz", addressForm: "tykani" },
	];
	assert.equal(resolveRecipientRule(rules, "petr@example.cz").addressForm, "tykani");
	assert.equal(resolveRecipientRule(rules, "jana@example.cz").addressForm, "neutral");
	assert.equal(resolveRecipientRule(rules, "jana@jinde.cz").addressForm, "vykani");

	const authored = authoredPart("Ahoj Petro,\n\nzítra to platí.\n\n-- \nDavid\n\nOn Mon, Petr wrote:\n> starý text");
	assert.match(authored, /zítra to platí/);
	assert.doesNotMatch(authored, /starý text|David/);
	assert.equal(detectWritingLanguage("Dobrý den, děkuji za zprávu, zítra se ozvu. S pozdravem"), "cs");
	assert.equal(detectWritingLanguage("Hello, thank you for the meeting tomorrow. Best regards"), "en");

	const prompt = writingStylePrompt({
		profile: { language: "cs", profileText: "- krátké věty" },
		rule: { addressForm: "tykani", greeting: "Ahoj Petro,", signOff: "Měj se", formalityShift: -1, language: "cs", notes: "" },
		formalityShift: -1,
	});
	assert.match(prompt, /tykání/);
	assert.match(prompt, /Ahoj Petro/);
	assert.match(prompt, /much more casual/);
	assert.match(prompt, /krátké věty/);

	assert.deepEqual(normalizeChoiceOptions("permission", undefined).map((o) => o.id), ["yes", "no"]);
	assert.throws(() => normalizeChoiceOptions("options", [{ label: "Only" }]), /at least two/);
});

test("style learning needs consent, draft tools apply rules, choices validate and audit", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "mailflare-style-"));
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
		VALUES ('email-1', 'user-1', 'mailbox-1', 'inbound', '<email-1@example.net>', 'Petr <petr@example.net>', 'owner@example.com', 'Schůzka', 'Ahoj, platí zítra schůzka? Děkuji, Petr', 'received', 'thread-1', 2);
		CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
		INSERT INTO ep_workspace_modules (module_id, enabled, updated_at) VALUES ('mail', 1, 1), ('keep', 1, 1);
		INSERT INTO agent_conversations (id, user_id, mailbox_id, title, created_at, updated_at) VALUES ('conv-1', 'user-1', 'mailbox-1', 't', 1, 1);
	`);

	const prompts = [];
	const server = createServer(async (request, response) => {
		let raw = "";
		for await (const chunk of request) raw += chunk;
		const body = JSON.parse(raw);
		const system = body.messages.find((message) => message.role === "system")?.content ?? "";
		const userText = body.messages.filter((message) => message.role === "user").map((message) => message.content).join("\n");
		prompts.push({ system, userText });
		const content = system.includes("summarise how a person writes")
			? "- krátké věty\n- oslovení Ahoj,\n- podpis Měj se"
			: system.includes("email reply body")
				? "Ahoj Petro,\n\nzítra to platí, těším se.\n\nMěj se"
				: JSON.stringify({ revisedText: "Formálnější verze textu.", changes: [] });
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify({ id: "mock-1", object: "chat.completion", created: 1, model: "test-model", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const address = server.address();
	const env = { DB: database, BUCKET: { get: async () => null, delete: async () => {} }, AI_BASE_URL: `http://127.0.0.1:${address.port}/v1`, AI_API_KEY: "test-key", AI_MODEL: "test-model" };
	const user = { id: "user-1", email: "owner@example.com", name: "Owner", role: "user" };
	const chat = { env, user, mailboxId: "mailbox-1", origin: "chat", conversationId: "conv-1" };

	// No consent: learning reads nothing and stores nothing.
	const samples = [{ toAddr: "petr@example.net", textBody: "Ahoj Petro, zítra to platí a děkuji za zprávu, ozvu se ráno.\n\n-- \nDavid\n\n> citace", htmlBody: null }];
	let learned = await learnWritingStyle(env, "user-1", samples);
	assert.deepEqual(learned.used, { cs: 0, en: 0 });
	assert.equal(prompts.length, 0);

	// Consent for cs only: profile is stored, raw mail is not.
	await saveWritingProfile(database, "user-1", { language: "cs", learnConsent: true });
	learned = await learnWritingStyle(env, "user-1", samples);
	assert.equal(learned.used.cs, 1);
	assert.match(prompts.at(-1).userText, /zítra to platí/);
	assert.doesNotMatch(prompts.at(-1).userText, /citace/);
	const profiles = await listWritingProfiles(database, "user-1");
	assert.match(profiles.find((p) => p.language === "cs").profileText, /krátké věty/);
	assert.equal(profiles.find((p) => p.language === "en").profileText, "");
	const stored = database.db.prepare("SELECT profile_text FROM ep_agent_writing_profiles WHERE user_id = 'user-1'").all();
	assert.doesNotMatch(JSON.stringify(stored), /ozvu se ráno/);

	// Rule proposed in chat, saved only on approval.
	const ruleProposal = await runPersonalizationTool(chat, "set_recipient_writing_rule", { recipient: "petr@example.net", addressForm: "tykani", greeting: "Ahoj Petro,", formalityShift: -1, language: "cs" });
	assert.equal(ruleProposal.status, "pending_approval");
	assert.equal((await listRecipientRules(database, "user-1")).length, 0);
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-rule', 'conv-1', 'tool', 'set_recipient_writing_rule', ?, 1)").run(JSON.stringify(ruleProposal));
	const ruleConfirmed = await confirmAgentAction(env, user, "msg-rule");
	assert.equal(ruleConfirmed.status, "approved");
	assert.equal((await listRecipientRules(database, "user-1"))[0].addressForm, "tykani");

	// Draft reply applies rule + profile, proposes only, never sends.
	const proposal = await runWritingTool(chat, "draft_reply_with_tone", { emailId: "email-1", tone: "friendly" });
	assert.equal(proposal.status, "pending_approval");
	assert.equal(proposal.changes.addressForm, "tykani");
	assert.equal(proposal.changes.formalityShift, -1);
	assert.match(prompts.at(-1).system, /tykání/);
	assert.match(prompts.at(-1).system, /krátké věty/);
	assert.equal(database.db.prepare("SELECT count(*) AS count FROM messages WHERE status = 'sent'").get().count, 0);

	// Formálněji button regenerates the pending proposal in place.
	database.db.prepare("INSERT INTO agent_chat_messages (id, conversation_id, role, tool_name, content, created_at) VALUES ('msg-draft', 'conv-1', 'tool', 'draft_reply_with_tone', ?, 1)").run(JSON.stringify(proposal));
	const adjusted = await adjustWritingProposal(env, user, "msg-draft", "more_formal");
	assert.equal(adjusted.status, "pending_approval");
	assert.equal(adjusted.input.formalityShift, 1);
	assert.deepEqual(adjusted.changes.styleAdjustments, ["more_formal"]);
	assert.equal(database.db.prepare("SELECT count(*) AS count FROM messages WHERE status = 'draft'").get().count, 0);
	// Another user cannot adjust it.
	await assert.rejects(adjustWritingProposal(env, { ...user, id: "user-2" }, "msg-draft", "shorter"), /not found/i);

	// Choices: ask via tool, server validates the answer and audits both steps.
	const asked = await runPersonalizationTool(chat, "ask_user_choice", {
		kind: "permission", purpose: "memory",
		title: "Mám si zapamatovat, že Petrovi tykáš?",
		options: [{ label: "Ano, zapamatuj" }, { label: "Ne" }],
	});
	assert.equal(asked.status, "pending_choice");
	assert.equal((await listPendingChoices(database, "user-1", "conv-1")).length, 1);
	await assert.rejects(answerChoice(database, "user-1", asked.choice.id, "option-99"), /not offered/);
	await assert.rejects(answerChoice(database, "user-2", asked.choice.id, "yes"), /not found/i);
	const answered = await answerChoice(database, "user-1", asked.choice.id, "yes");
	assert.equal(answered.status, "answered");
	await assert.rejects(answerChoice(database, "user-1", asked.choice.id, "no"), /already answered/);
	const audit = await listChoiceAudit(database, "user-1", asked.choice.id);
	assert.deepEqual(audit.map((entry) => entry.event), ["created", "answered"]);
	assert.equal(audit[1].detail.optionId, "yes");

	// Expired choices refuse answers.
	const stale = await createChoice(database, { userId: "user-1", kind: "confirm", title: "Platí?" });
	database.db.prepare("UPDATE ep_agent_choices SET expires_at = 1 WHERE id = ?").run(stale.id);
	await assert.rejects(answerChoice(database, "user-1", stale.id, "yes"), /expired/);

	// Options choice needs variants; MCP origin cannot ask.
	await assert.rejects(runPersonalizationTool({ ...chat, origin: "mcp" }, "ask_user_choice", { kind: "confirm", title: "?" }), /only be asked in the chat/);
	const variants = await runPersonalizationTool(chat, "ask_user_choice", { kind: "options", title: "Který termín?", options: [{ label: "Úterý" }, { label: "Středa" }] });
	assert.deepEqual(variants.choice.options.map((o) => o.id), ["option-1", "option-2"]);
});
