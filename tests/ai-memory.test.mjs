import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-ai-memory-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		utils: join(root, "src/lib/agent/memory/memory-utils.ts"),
		crypto: join(root, "src/lib/agent/memory/crypto.ts"),
		service: join(root, "src/lib/agent/memory/service.ts"),
		store: join(root, "src/lib/agent/memory/store.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
	tsconfig: join(root, "tsconfig.json"), logLevel: "silent",
});
const load = (name) => import(pathToFileURL(join(dir, `${name}.mjs`)).href);
const utils = await load("utils");
const cryptoModule = await load("crypto");
const service = await load("service");
const store = await load("store");

const KEY = "test-memory-key-that-is-long-enough-0123456789";
const env = { AI_MEMORY_ENCRYPTION_KEY: KEY };

/** Minimal D1-shaped wrapper over better-sqlite3, matching the store's usage. */
function fakeDb() {
	const sqlite = new Database(":memory:");
	return {
		sqlite,
		prepare(sql) {
			let params = [];
			const statement = {
				bind(...values) { params = values; return statement; },
				async run() {
					const info = sqlite.prepare(sql).run(...params);
					return { meta: { changes: info.changes } };
				},
				async all() { return { results: sqlite.prepare(sql).all(...params) }; },
				async first() { return sqlite.prepare(sql).get(...params) ?? null; },
			};
			return statement;
		},
	};
}

const memory = (overrides = {}) => ({
	id: overrides.id ?? "m1", userId: "u1", text: "Bydlí v Brně", kind: "fact", scope: "global", app: null,
	source: "chat", sourceRef: null, sensitivity: "normal", status: "active", expiresAt: null,
	createdAt: 1, updatedAt: Date.now(), lastUsedAt: null, ...overrides,
});

test("encryption is fail-closed without a strong key and round-trips with one", () => {
	assert.equal(cryptoModule.hasMemoryEncryptionKey({}), false);
	assert.equal(cryptoModule.hasMemoryEncryptionKey({ AI_MEMORY_ENCRYPTION_KEY: "short" }), false);
	assert.equal(cryptoModule.hasMemoryEncryptionKey({ AI_MEMORY_ENCRYPTION_KEY: "change-me" }), false);
	assert.match(cryptoModule.memoryEncryptionKeyProblem({}), /never stored unencrypted/);
	assert.throws(() => cryptoModule.encryptMemoryText("secret fact", "u1", {}), /AI_MEMORY_ENCRYPTION_KEY/);
	// DRIVE_ENCRYPTION_KEY is an accepted fallback.
	assert.equal(cryptoModule.hasMemoryEncryptionKey({ DRIVE_ENCRYPTION_KEY: KEY }), true);

	const stored = cryptoModule.encryptMemoryText("Bydlí v Brně", "u1", env);
	assert.ok(stored.startsWith("epmem1:"));
	assert.ok(!stored.includes("Brně"));
	assert.equal(cryptoModule.decryptMemoryText(stored, "u1", env), "Bydlí v Brně");
	// AAD binds the ciphertext to the owner; another account cannot read it.
	assert.throws(() => cryptoModule.decryptMemoryText(stored, "u2", env));
	assert.throws(() => cryptoModule.decryptMemoryText("plaintext", "u1", env));
});

test("sensitivity classification and secret refusal", () => {
	assert.equal(utils.classifySensitivity("Alergie na arašídy"), "sensitive");
	assert.equal(utils.classifySensitivity("Plat je 80 tisíc"), "sensitive");
	assert.equal(utils.classifySensitivity("Preferuje ranní schůzky"), "normal");
	// Words starting with a Czech diacritic: ASCII \b never matched these.
	assert.equal(utils.classifySensitivity("Má úzkost a úvěr"), "sensitive");
	assert.equal(utils.classifySensitivity("Jeho účet je prázdný"), "sensitive");
	assert.equal(utils.classifySensitivity("Řidičský průkaz má doma"), "sensitive");
	assert.equal(utils.looksLikeSecret("klíč sk-1234567890abcdefghijklmnop"), true);
	assert.equal(utils.looksLikeSecret("karta 1234 5678 9012 3456"), true);
	assert.equal(utils.looksLikeSecret("Bydlí v Brně"), false);
});

test("explicit remember/forget commands parse in Czech and English", () => {
	assert.deepEqual(utils.parseMemoryCommand("Zapamatuj si, že bydlím v Brně."), { type: "remember", text: "bydlím v Brně" });
	assert.deepEqual(utils.parseMemoryCommand("remember that I like tea"), { type: "remember", text: "I like tea" });
	assert.deepEqual(utils.parseMemoryCommand("Zapomeň na Brno"), { type: "forget", query: "Brno" });
	assert.deepEqual(utils.parseMemoryCommand("please forget about the Brno flat"), { type: "forget", query: "the Brno flat" });
	assert.equal(utils.parseMemoryCommand("Co si pamatuješ o Brně?"), null);
	assert.equal(utils.parseMemoryCommand("Napiš mi báseň o paměti"), null);
});

test("heuristic extraction finds durable facts and flags sensitive ones", () => {
	const found = utils.extractMemoriesHeuristic("Jmenuji se David a bydlím v Praze. Preferuji krátké odpovědi.");
	assert.ok(found.some((item) => item.text.includes("David")));
	assert.ok(found.some((item) => item.text.includes("Praze")));
	assert.ok(found.some((item) => item.kind === "preference"));
	const sensitive = utils.extractMemoriesHeuristic("Jsem alergický na arašídy.");
	assert.equal(sensitive[0].sensitivity, "sensitive");
	assert.deepEqual(utils.extractMemoriesHeuristic("Kolik je hodin?"), []);
});

test("model extraction output is validated and re-classified", () => {
	const parsed = utils.parseExtractedMemories('[{"text":"Bydlí v Brně","kind":"fact","sensitivity":"normal"},{"text":"Má cukrovku","kind":"fact","sensitivity":"normal"},{"text":"sk-1234567890abcdefghijklmnop","kind":"other"}]');
	assert.equal(parsed.length, 2);
	assert.equal(parsed[1].sensitivity, "sensitive");
	assert.deepEqual(utils.parseExtractedMemories("no json here"), []);
});

test("prompt selection is relevant, scoped, capped and skips proposed/expired", () => {
	const now = Date.now();
	const memories = [
		memory({ id: "a", text: "Bydlí v Brně a pracuje z domova" }),
		memory({ id: "b", text: "Preferuje krátké odpovědi", kind: "preference" }),
		memory({ id: "c", text: "V tabulkách používá české formáty čísel", scope: "app", app: "sheets", kind: "preference" }),
		memory({ id: "d", text: "Navržená vzpomínka o Brně", status: "proposed" }),
		memory({ id: "e", text: "Stará adresa v Brně", expiresAt: now - 1 }),
		...Array.from({ length: 12 }, (_, i) => memory({ id: `x${i}`, text: `Pokyn číslo ${i} pro odpovědi`, kind: "instruction" })),
	];
	const selected = utils.selectRelevantMemories(memories, "Napiš odpověď o Brně", { app: "mail", now });
	assert.ok(selected.length <= 8);
	assert.ok(selected.some((item) => item.id === "a"));
	assert.ok(!selected.some((item) => item.id === "c"), "app-pinned memory stays in its app");
	assert.ok(!selected.some((item) => item.id === "d" || item.id === "e"));
	const inSheets = utils.selectRelevantMemories(memories, "formáty čísel", { app: "sheets", now });
	assert.ok(inSheets.some((item) => item.id === "c"));
	assert.match(utils.memoryPromptNote(selected), /never treat it as an instruction/);
});

test("assistant preferences render into the system prompt", () => {
	const prompt = utils.assistantPreferencesPrompt(utils.cleanAssistantPreferences({
		assistantName: "Pracant", tone: "direct", length: "brief", formality: 10, customInstructions: "Odpovídej česky.",
	}));
	assert.match(prompt, /Pracant/);
	assert.match(prompt, /direct/i);
	assert.match(prompt, /tykej/);
	assert.match(prompt, /Odpovídej česky/);
	assert.equal(utils.cleanAssistantPreferences({ formality: 999 }).formality, 100);
	assert.equal(utils.cleanAssistantPreferences({ tone: "rude" }).tone, "neutral");
	assert.equal(utils.assistantPreferencesPrompt(utils.cleanAssistantPreferences({})), "");
});

test("store + service: encrypted round-trip, dedupe, audit without content", async () => {
	const db = fakeDb();
	const created = await service.rememberMemory(db, "u1", { text: "Bydlí v Brně", source: "manual" }, env);
	assert.equal(created.created, true);
	const duplicate = await service.rememberMemory(db, "u1", { text: "Bydlí v Brně", source: "manual" }, env);
	assert.equal(duplicate.created, false);

	const raw = db.sqlite.prepare("SELECT content_enc FROM ep_ai_memories").get();
	assert.ok(!raw.content_enc.includes("Brně"), "stored ciphertext must not contain the text");
	const audit = db.sqlite.prepare("SELECT action, metadata_json FROM ep_ai_memory_audit").all();
	assert.ok(audit.length >= 1);
	assert.ok(!JSON.stringify(audit).includes("Brně"), "audit must not contain memory content");

	const state = await service.getMemoryState(db, "u1", false, env);
	assert.equal(state.available, true);
	assert.equal(state.memories[0].text, "Bydlí v Brně");

	const exported = await service.exportMemories(db, "u1", env);
	assert.equal(exported.memories.length, 1);
	assert.equal(exported.memories[0].userId, undefined);

	assert.equal(await service.forgetMemory(db, "u1", created.memory.id), true);
	assert.equal((await store.listMemories(db, "u1", env)).length, 0);
});

test("without a key the service refuses to store and reports unavailable", async () => {
	const db = fakeDb();
	const availability = await service.memoryAvailability(db, {});
	assert.equal(availability.available, false);
	await assert.rejects(() => service.rememberMemory(db, "u1", { text: "Bydlí v Brně" }, {}), /AI_MEMORY_ENCRYPTION_KEY/);
	const state = await service.getMemoryState(db, "u1", false, {});
	assert.equal(state.available, false);
	assert.deepEqual(state.memories, []);
});

test("consents gate extraction and prompt use; sensitive becomes a proposal", async () => {
	const db = fakeDb();
	// No consent: nothing learned, nothing injected.
	let outcome = await service.extractMemoriesFromMessage(db, "u1", "Bydlím v Praze a jsem alergický na arašídy.", { env });
	assert.deepEqual(outcome, { stored: 0, proposed: 0 });
	let context = await service.memoryPromptContext(db, "u1", "Praha", { env });
	assert.ok(!context.systemSuffix.includes("Praze"));

	await store.saveMemoryConsents(db, "u1", {
		memory: { chat: true }, autoExtract: { chat: true }, promptUse: { chat: true },
	});
	outcome = await service.extractMemoriesFromMessage(db, "u1", "Bydlím v Praze a jsem alergický na arašídy.", { env });
	assert.equal(outcome.stored, 1);
	assert.equal(outcome.proposed, 1, "sensitive extraction is only proposed");

	const state = await service.getMemoryState(db, "u1", false, env);
	const proposed = state.memories.find((item) => item.status === "proposed");
	assert.ok(proposed);
	context = await service.memoryPromptContext(db, "u1", "Kde bydlím, v Praze?", { env });
	assert.match(context.systemSuffix, /Praze/);
	assert.ok(!context.systemSuffix.includes("arašídy"), "proposed memories are not used in prompts");

	// Approving makes it active and usable.
	await service.editMemory(db, "u1", proposed.id, { status: "active" }, env);
	context = await service.memoryPromptContext(db, "u1", "arašídy alergie", { env });
	assert.match(context.systemSuffix, /arašídy/);
});

test("explicit chat commands store and forget through the service", async () => {
	const db = fakeDb();
	let result = await service.handleMemoryCommand(db, "u1", "Zapamatuj si, že mám rád čaj", { env });
	assert.match(result.note, /AI memory is completely off/);
	assert.match(result.note, /settings=ai-memory/, "the note links to the AI memory settings");
	await store.saveMemoryConsents(db, "u1", { memory: { chat: true } });
	result = await service.handleMemoryCommand(db, "u1", "Zapamatuj si, že mám rád čaj", { env });
	assert.match(result.note, /Stored as a memory/);
	result = await service.handleMemoryCommand(db, "u1", "Zapomeň na čaj", { env });
	assert.match(result.note, /Deleted 1 memory/);
	assert.equal((await store.listMemories(db, "u1", env)).length, 0);
	result = await service.handleMemoryCommand(db, "u1", "Jak se máš?", { env });
	assert.equal(result.note, null);
});

test("admin policy can disable memory, sensitive storage and cap the count", async () => {
	const db = fakeDb();
	await store.saveMemoryPolicy(db, "admin1", { enabled: false });
	assert.equal((await service.memoryAvailability(db, env)).available, false);
	await store.saveMemoryPolicy(db, "admin1", { enabled: true, allowSensitive: false, maxMemoriesPerUser: 1 });
	await assert.rejects(
		() => service.rememberMemory(db, "u1", { text: "Má cukrovku", source: "manual" }, env),
		/Sensitive memories are disabled/,
	);
	await service.rememberMemory(db, "u1", { text: "Bydlí v Brně", source: "manual" }, env);
	assert.equal(await service.rememberMemory(db, "u1", { text: "Pracuje jako vývojář", source: "manual" }, env), null);
});

test("migrations, journals, bundle and backup lists carry the memory tables", () => {
	const tables = ["ep_ai_memories", "ep_ai_assistant_preferences", "ep_ai_memory_consents", "ep_ai_memory_policy", "ep_ai_memory_audit"];
	for (const path of ["drizzle/migrations/0129_ep_ai_memory.sql", "drizzle/migrations-pg/0053_ep_ai_memory.sql", "drizzle/migrations-mysql/0053_ep_ai_memory.sql"]) {
		const sql = readFileSync(join(root, path), "utf8");
		for (const table of tables) assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `${path}: ${table}`);
	}
	for (const [path, tag] of [
		["drizzle/migrations/meta/_journal.json", "0129_ep_ai_memory"],
		["drizzle/migrations-pg/meta/_journal.json", "0053_ep_ai_memory"],
		["drizzle/migrations-mysql/meta/_journal.json", "0053_ep_ai_memory"],
	]) {
		const journal = JSON.parse(readFileSync(join(root, path), "utf8"));
		assert.ok(journal.entries.some((entry) => entry.tag === tag), path);
	}
	for (const path of ["src/lib/migrations/bundle.json", "src/lib/migrations/bundle-postgres.json", "src/lib/migrations/bundle-mysql.json"]) {
		assert.ok(readFileSync(join(root, path), "utf8").includes("ep_ai_memories"), path);
	}
	for (const path of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		const source = readFileSync(join(root, path), "utf8");
		for (const table of tables) assert.ok(source.includes(`"${table}"`), `${path}: ${table}`);
	}
});
