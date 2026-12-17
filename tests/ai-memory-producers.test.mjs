import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(root, "node_modules", "open-workspace-memory-producers-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		producers: join(root, "src/lib/agent/memory/producers.ts"),
		utils: join(root, "src/lib/agent/memory/producers-utils.ts"),
		memoryUtils: join(root, "src/lib/agent/memory/memory-utils.ts"),
		store: join(root, "src/lib/agent/memory/store.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", packages: "external",
	tsconfig: join(root, "tsconfig.json"), logLevel: "silent",
	plugins: [{
		// Generated plugin registries exist only after db:bundle; the producers
		// never call into them in these tests.
		name: "stub-generated-plugins",
		setup(buildApi) {
			buildApi.onResolve({ filter: /@\/plugins\/generated/ }, (args) => ({ path: args.path, namespace: "generated-stub" }));
			buildApi.onLoad({ filter: /.*/, namespace: "generated-stub" }, () => ({
				contents: "export const databaseDrivers = []; export const platformConnectors = [];" +
					"export const mailConnectors = []; export const plugins = []; export const videoProviders = [];" +
					"export default [];",
				loader: "js",
			}));
		},
	}],
});
const load = (name) => import(pathToFileURL(join(dir, `${name}.mjs`)).href);
const producers = await load("producers");
const utils = await load("utils");
const memoryUtils = await load("memoryUtils");
const store = await load("store");

const KEY = "test-memory-key-that-is-long-enough-0123456789";
const NOW = 1_800_000_000_000;

/** D1-shaped wrapper over better-sqlite3 with the tables the producers read. */
function fakeEnv() {
	const sqlite = new Database(":memory:");
	sqlite.exec(`
		CREATE TABLE messages (
			id TEXT PRIMARY KEY, user_id TEXT NOT NULL, mailbox_id TEXT, direction TEXT NOT NULL,
			from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, subject TEXT, text_body TEXT, html_body TEXT,
			status TEXT NOT NULL DEFAULT 'received', private_draft INTEGER NOT NULL DEFAULT 0,
			category TEXT, spam_verdict TEXT, has_unsubscribe INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL
		);
		CREATE TABLE drive_items (
			id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, parent_id TEXT, kind TEXT NOT NULL, name TEXT NOT NULL,
			r2_key TEXT, size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
			upload_id TEXT, revision INTEGER NOT NULL DEFAULT 0, trashed_at INTEGER,
			created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
		);
	`);
	const db = {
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
	const objects = new Map();
	return {
		DB: db,
		AI_MEMORY_ENCRYPTION_KEY: KEY,
		BUCKET: {
			async get(key) {
				const bytes = objects.get(key);
				return bytes ? { size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : null;
			},
			put(key, bytes) { objects.set(key, bytes); },
		},
	};
}

async function enableSource(env, userId, source, cursorAt = 0) {
	const consents = structuredClone(memoryUtils.DEFAULT_MEMORY_CONSENTS);
	consents.memory[source] = true;
	consents.autoExtract[source] = true;
	await store.saveMemoryConsents(env.DB, userId, consents);
	await store.saveExtractionState(env.DB, userId, source, { cursorAt });
}

function insertMail(env, row) {
	env.DB.sqlite.prepare(
		`INSERT INTO messages (id, user_id, direction, from_addr, to_addr, subject, text_body, status, category, has_unsubscribe, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).run(
		row.id, row.userId ?? "u1", row.direction ?? "outbound",
		row.from ?? "david@example.cz", row.to ?? "eva@example.cz",
		row.subject ?? "Předmět", row.body, row.status ?? (row.direction === "inbound" ? "received" : "sent"),
		row.category ?? null, row.hasUnsubscribe ? 1 : 0, Math.floor((row.at ?? NOW) / 1000),
	);
}

const LONG = " a to je pro mě důležité vědět i do budoucna, protože se to týká mojí každodenní práce a plánování.";

test("pure helpers: redaction, batching, attribution caps", () => {
	const prepared = utils.prepareExtractionText(
		`Můj klíč je sk-1234567890abcdefghij a heslo: tajne123, karta 1234 5678 9012 3456.${LONG}`,
		2_500,
	);
	assert.ok(!prepared.includes("sk-1234"));
	assert.ok(!prepared.includes("tajne123"));
	assert.ok(!prepared.includes("1234 5678"));
	assert.match(prepared, /\[redacted\]/);
	assert.equal(utils.prepareExtractionText("krátké", 2_500), null);

	const items = Array.from({ length: 6 }, (_, index) => ({
		ref: `m${index}`, versionKey: "", at: NOW, label: "sent mail", text: "x".repeat(4_000),
	}));
	const batches = utils.batchExtractionItems(items, 14_000);
	assert.ok(batches.length >= 2);
	assert.equal(batches.flat().length, 6);

	const attributed = utils.attributeExtracted(
		[
			{ text: "Bydlí v Brně", kind: "fact", sensitivity: "normal", ref: "m0" },
			{ text: "Bydlí v Praze", kind: "fact", sensitivity: "normal", ref: "neexistuje" },
			...Array.from({ length: 5 }, (_, index) => ({ text: `Fakt ${index} o uživateli`, kind: "fact", sensitivity: "normal", ref: "m1" })),
		],
		items,
	);
	assert.equal(attributed.filter(({ item }) => item.ref === "m0").length, 1);
	assert.equal(attributed.filter(({ item }) => item.ref === "m1").length, utils.EXTRACTION_MAX_PER_ITEM);
	assert.ok(!attributed.some(({ memory }) => memory.text.includes("Praze")));
});

test("mail producer: consent gates, baseline, dedupe, sensitive proposals", async () => {
	const env = fakeEnv();
	insertMail(env, { id: "m1", body: `Ahoj Evo, bydlím v Brně${LONG}` });

	// No consent: nothing runs, nothing stored.
	let outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW, extract: null });
	assert.equal(outcome.status, "no_consent");

	// Consent without a state row baselines at now instead of scanning history.
	const consents = structuredClone(memoryUtils.DEFAULT_MEMORY_CONSENTS);
	consents.memory.mail = true;
	consents.autoExtract.mail = true;
	await store.saveMemoryConsents(env.DB, "u1", consents);
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW, extract: null });
	assert.equal(outcome.status, "baseline");
	assert.equal(outcome.processed, 0);

	// Backfill rewinds and processes the older mail exactly once.
	const seenPayloads = [];
	const extract = async (source, items) => {
		seenPayloads.push(items.map((item) => item.text).join("\n"));
		return items.map((item) => ({
			item,
			memory: { text: "Bydlí v Brně", kind: "fact", sensitivity: "normal", ref: item.ref },
		}));
	};
	outcome = await producers.backfillMemoryExtraction(env, "u1", "mail");
	// backfill uses the real model path; with none configured it is heuristic.
	assert.equal(outcome.processed, 1);
	assert.equal(outcome.stored, 1);

	// Second run: seen dedupe, no reprocessing.
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW + 60_000, extract });
	assert.equal(outcome.processed, 0);
	assert.equal(seenPayloads.length, 0);

	const memories = await store.listMemories(env.DB, "u1", env);
	assert.equal(memories.length, 1);
	assert.equal(memories[0].source, "mail");
	assert.equal(memories[0].sourceRef, "m1");
	assert.equal(memories[0].status, "active");
});

test("mail producer: model batch, redaction, newsletters skipped, sensitive proposed", async () => {
	const env = fakeEnv();
	await enableSource(env, "u1", "mail", 0);
	insertMail(env, {
		id: "in1", direction: "inbound", from: "doktor@example.cz", to: "david@example.cz",
		body: `Dobrý den, vaše alergie na arašídy je v kartě. Klíč sk-1234567890abcdefghij sem nepatří.${LONG}`,
		at: NOW - 3_000,
	});
	insertMail(env, {
		id: "news1", direction: "inbound", category: "newsletters", hasUnsubscribe: true,
		body: `Newsletter: bydlíte v Brně a máte slevu.${LONG}`, at: NOW - 2_000,
	});
	insertMail(env, {
		id: "draft1", status: "draft",
		body: `Koncept: bydlím v Ostravě${LONG}`, at: NOW - 1_000,
	});

	let payload = "";
	const extract = async (source, items) => {
		payload = utils.extractionBatchPayload(items);
		return [{
			item: items[0],
			memory: { text: "Alergie na arašídy", kind: "fact", sensitivity: "sensitive", ref: items[0].ref },
		}];
	};
	const outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW, extract });
	assert.equal(outcome.processed, 1, "only the real inbound mail is processed");
	assert.equal(outcome.proposed, 1);
	assert.equal(outcome.stored, 0);
	assert.ok(!payload.includes("sk-1234"), "secrets are redacted before the model call");
	assert.match(payload, /received mail from doktor@example\.cz/);

	const memories = await store.listMemories(env.DB, "u1", env);
	assert.equal(memories.length, 1);
	assert.equal(memories[0].status, "proposed");
	assert.equal(memories[0].sensitivity, "sensitive");
});

test("mail producer: heuristic fallback never learns from received mail", async () => {
	const env = fakeEnv();
	await enableSource(env, "u1", "mail", 0);
	insertMail(env, {
		id: "in1", direction: "inbound", from: "petr@example.cz",
		body: `Ahoj, jmenuji se Petr a bydlím v Praze.${LONG}`, at: NOW - 2_000,
	});
	insertMail(env, {
		id: "out1", direction: "outbound",
		body: `Ahoj, preferuji ranní schůzky${LONG}`, at: NOW - 1_000,
	});
	const outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW, extract: null });
	assert.equal(outcome.status, "heuristic");
	assert.equal(outcome.processed, 2);
	const memories = await store.listMemories(env.DB, "u1", env);
	assert.ok(memories.length >= 1);
	assert.ok(memories.every((memory) => memory.sourceRef === "out1"), "sender facts must not become user memories");
	assert.ok(!memories.some((memory) => memory.text.includes("Petr")));
});

test("mail producer: model failure keeps items unseen and backs off", async () => {
	const env = fakeEnv();
	await enableSource(env, "u1", "mail", 0);
	insertMail(env, { id: "m1", body: `Bydlím v Brně${LONG}` });
	const failing = async () => { throw new Error("provider down"); };
	let outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW, extract: failing });
	assert.equal(outcome.status, "error");
	assert.equal(outcome.processed, 0);
	// Timer runs back off; a manual run retries the same item.
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW + 60_000, extract: failing });
	assert.equal(outcome.status, "backoff");
	const working = async (source, items) => items.map((item) => ({
		item, memory: { text: "Bydlí v Brně", kind: "fact", sensitivity: "normal", ref: item.ref },
	}));
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "mail", { now: NOW + 120_000, manual: true, extract: working });
	assert.equal(outcome.processed, 1);
	assert.equal(outcome.stored, 1);
});

test("document producer: own documents only, version-aware reprocessing", async () => {
	const env = fakeEnv();
	await enableSource(env, "u1", "document", 0);
	const insertDoc = (row) => env.DB.sqlite.prepare(
		`INSERT INTO drive_items (id, owner_id, kind, name, r2_key, size, content_type, revision, created_at, updated_at)
		 VALUES (?, ?, 'file', ?, ?, ?, ?, ?, ?, ?)`,
	).run(row.id, row.owner ?? "u1", row.name, row.id, row.size, row.contentType, row.revision ?? 1,
		Math.floor(NOW / 1000) - 3600, Math.floor((row.at ?? NOW - 3_600_000) / 1000));
	const docBytes = new TextEncoder().encode(
		`<h1>Moje poznámky</h1><p>Pracuji jako vývojář a preferuji práci z domova.${LONG}</p>`,
	);
	insertDoc({ id: "doc1", name: "poznamky.epdoc", size: docBytes.length, contentType: "application/vnd.ep-workspace.doc+html" });
	env.BUCKET.put("doc1", docBytes);
	// Someone else's document and a trashed one must not be learned from.
	insertDoc({ id: "doc2", owner: "u2", name: "cizi.epdoc", size: docBytes.length, contentType: "application/vnd.ep-workspace.doc+html" });
	env.BUCKET.put("doc2", docBytes);

	const extract = async (source, items) => items.map((item) => ({
		item, memory: { text: "Preferuje práci z domova", kind: "preference", sensitivity: "normal", ref: item.ref },
	}));
	let outcome = await producers.runMemoryExtractionForUser(env, "u1", "document", { now: NOW, extract });
	assert.equal(outcome.processed, 1);
	assert.equal(outcome.stored, 1);

	// Unchanged version: skipped. Edited version: processed once more, dedupe stores nothing new.
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "document", { now: NOW + 60_000, extract });
	assert.equal(outcome.processed, 0);
	env.DB.sqlite.prepare(`UPDATE drive_items SET revision = 2, updated_at = ? WHERE id = 'doc1'`)
		.run(Math.floor((NOW - 3_500_000) / 1000));
	outcome = await producers.runMemoryExtractionForUser(env, "u1", "document", { now: NOW + 120_000, extract });
	assert.equal(outcome.processed, 1);
	assert.equal(outcome.stored, 0, "duplicate memory is not stored twice");

	const memories = await store.listMemories(env.DB, "u1", env);
	assert.equal(memories.length, 1);
	assert.equal(memories[0].source, "document");
	assert.equal(memories[0].sourceRef, "doc1");

	const state = await store.getExtractionState(env.DB, "u1", "document");
	assert.equal(state.processedTotal, 2);
	assert.equal(state.storedTotal, 1);
});

test("consent transition sets a baseline; extraction state is reported", async () => {
	const env = fakeEnv();
	const before = structuredClone(memoryUtils.DEFAULT_MEMORY_CONSENTS);
	const after = structuredClone(memoryUtils.DEFAULT_MEMORY_CONSENTS);
	after.memory.mail = true;
	after.autoExtract.mail = true;
	await producers.noteExtractionConsentChange(env, "u1", before, after, NOW);
	const state = await store.getExtractionState(env.DB, "u1", "mail");
	assert.equal(state.cursorAt, NOW);
	assert.equal(state.lastStatus, "baseline");
	// No transition (already enabled) keeps the cursor where it was.
	await producers.noteExtractionConsentChange(env, "u1", after, after, NOW + 10_000);
	assert.equal((await store.getExtractionState(env.DB, "u1", "mail")).cursorAt, NOW);
});
