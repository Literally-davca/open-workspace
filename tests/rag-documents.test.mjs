import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "mailflare-rag-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: { core: join(root, "src/lib/rag/core.ts") },
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
});
const core = await import(pathToFileURL(join(dir, "core.mjs")).href);
const {
	DEFAULT_RAG_POLICY, RAG_MAX_CHUNKS, chunkDocument, citationFor, cosineSimilarity, embedText,
	estimateIndex, filterAccessible, normalizeRagPolicy, notFoundResult, rankCandidates,
	selectHits, splitSections, tokenize,
} = core;

const candidate = (id, itemId, fileName, section, text) => ({
	id, itemId, fileName, section, text,
	tokenCount: Math.ceil(text.length / 3.5),
	embedding: embedText(text),
});

test("tokenize folds Czech diacritics so queries match either spelling", () => {
	assert.deepEqual(tokenize("Příliš žluťoučký kůň"), ["prilis", "zlutoucky", "kun"]);
	assert.deepEqual(tokenize("výpovědní lhůta"), tokenize("vypovedni lhuta"));
});

test("chunking keeps section labels for citations (headings, slides, pages)", () => {
	const sections = splitSections("# Smlouva\n\nÚvodní text.\n\n## Výpověď\n\nVýpovědní lhůta je tři měsíce.");
	assert.deepEqual(sections.map((section) => section.label), ["Smlouva", "Výpověď"]);
	const slides = splitSections("Slide 1: Úvod\nVítejte\n\nSlide 2: Rozpočet\nČísla");
	assert.deepEqual(slides.map((section) => section.label), ["Slide 1: Úvod", "Slide 2: Rozpočet"]);
	const pages = splitSections("první strana\f druhá strana");
	assert.deepEqual(pages.map((page) => page.label), ["strana 1", "strana 2"]);
	assert.equal(citationFor("smlouva.pdf", "strana 2"), "[smlouva.pdf, strana 2]");
});

test("long sections chunk with bounded size and overlap", () => {
	const text = Array.from({ length: 40 }, (_, index) => `Odstavec ${index} ${"slovo ".repeat(40)}`).join("\n\n");
	const chunks = chunkDocument(text);
	assert.ok(chunks.length > 3);
	for (const chunk of chunks) assert.ok(chunk.text.length <= 1_600, `chunk too long: ${chunk.text.length}`);
});

test("local embeddings are deterministic and rank related text above unrelated", () => {
	const query = embedText("výpovědní lhůta smlouvy");
	assert.deepEqual(query, embedText("výpovědní lhůta smlouvy"));
	const related = cosineSimilarity(query, embedText("Výpovědní lhůta této smlouvy činí tři měsíce."));
	const unrelated = cosineSimilarity(query, embedText("Recept na svíčkovou: hovězí maso, smetana, knedlík."));
	assert.ok(related > unrelated, `${related} should beat ${unrelated}`);
	assert.ok(related > 0.2);
});

test("hybrid ranking puts the relevant chunk first, BM25-only fallback also works", () => {
	const candidates = [
		candidate("1", "a", "smlouva.docx", "Výpověď", "Výpovědní lhůta činí tři měsíce od doručení výpovědi."),
		candidate("2", "b", "recept.docx", "oddíl 1", "Svíčková se podává s knedlíkem a brusinkami."),
		candidate("3", "c", "poznamky.docx", "oddíl 1", "Schůzka v pondělí, připomenout smlouvu a faktury."),
	];
	for (const useEmbeddings of [true, false]) {
		const hits = rankCandidates("jaká je výpovědní lhůta", candidates, useEmbeddings);
		assert.equal(hits[0].id, "1");
		assert.equal(hits[0].citation, "[smlouva.docx, Výpověď]");
		assert.ok(!hits.some((hit) => hit.id === "2"), "unrelated chunk must fall below the floor");
	}
});

test("selection honours the 6–10 chunk cap, per-file cap and token budget", () => {
	const hits = Array.from({ length: 30 }, (_, index) => ({
		...candidate(String(index), `file-${index % 4}`, `f${index % 4}.docx`, "oddíl 1", "x".repeat(1_200)),
		score: 1 - index / 100, bm25: 1, cosine: 0.5, citation: `[f${index % 4}.docx, oddíl 1]`,
	}));
	const { selected, promptTokens } = selectHits(hits, 99, 3_500);
	assert.ok(selected.length <= RAG_MAX_CHUNKS);
	assert.ok(promptTokens <= 3_500, `prompt tokens ${promptTokens}`);
	const perFile = new Map();
	for (const hit of selected) perFile.set(hit.itemId, (perFile.get(hit.itemId) ?? 0) + 1);
	for (const count of perFile.values()) assert.ok(count <= 3);
	const small = selectHits(hits, 6, 800);
	assert.ok(small.selected.length >= 1 && small.promptTokens <= 800 + 400);
});

test("per-query ACL filter drops unshared, deleted, stale and uncovered chunks", () => {
	const candidates = [
		{ id: "keep", itemId: "a", versionKey: "1:10:100" },
		{ id: "unshared", itemId: "b", versionKey: "1:10:100" },
		{ id: "deleted", itemId: "gone", versionKey: "1:10:100" },
		{ id: "stale", itemId: "c", versionKey: "1:10:100" },
		{ id: "moved-out", itemId: "d", versionKey: "1:10:100" },
	];
	const access = new Map([
		["a", { role: "view", versionKey: "1:10:100", coveredBySource: true }],
		["b", { role: null, versionKey: "1:10:100", coveredBySource: true }],
		["c", { role: "owner", versionKey: "2:12:200", coveredBySource: true }],
		["d", { role: "owner", versionKey: "1:10:100", coveredBySource: false }],
	]);
	assert.deepEqual(filterAccessible(candidates, access).map((entry) => entry.id), ["keep"]);
});

test("strict mode: not-found results instruct the model not to invent", () => {
	for (const reason of ["disabled", "no_consent", "no_index", "no_match"]) {
		const result = notFoundResult("dotaz", reason);
		assert.equal(result.found, false);
		assert.match(result.instruction, /nenašel jsem/);
		assert.match(result.instruction, /Do not answer/);
	}
});

test("policy clamps chunks to 6–10 and estimate is free and limit-aware", () => {
	assert.equal(normalizeRagPolicy({ maxChunksPerQuery: 99 }).maxChunksPerQuery, 10);
	assert.equal(normalizeRagPolicy({ maxChunksPerQuery: 1 }).maxChunksPerQuery, 6);
	assert.equal(normalizeRagPolicy(null).requireConsent, true);
	const estimate = estimateIndex([{ size: 120_000 }, { size: 60_000 }], DEFAULT_RAG_POLICY, 199, 0);
	assert.equal(estimate.embeddingCostUsd, 0);
	assert.equal(estimate.fileCount, 2);
	assert.ok(estimate.estimatedChunks > 50);
	assert.equal(estimate.exceedsFileLimit, true);
	assert.equal(estimate.maxPromptTokensPerQuery, DEFAULT_RAG_POLICY.maxPromptTokens);
});

test("wiring: tool in registry, purge on delete, migrations and backup lists", () => {
	const read = (path) => readFileSync(join(root, path), "utf8");
	assert.match(read("src/lib/tools/registry.ts"), /ragTools/);
	assert.match(read("src/lib/rag/tool.ts"), /search_documents/);
	assert.match(read("src/lib/drive/access.ts"), /purgeRagItems\(env\.DB, ids\)/);
	assert.match(read("src/lib/agent/model.ts"), /search_documents/);
	for (const path of [
		"drizzle/migrations/0130_ep_rag_documents.sql",
		"drizzle/migrations-pg/0054_ep_rag_documents.sql",
		"drizzle/migrations-mysql/0054_ep_rag_documents.sql",
	]) {
		const sql = read(path);
		for (const table of ["ep_rag_settings", "ep_rag_consents", "ep_rag_sources", "ep_rag_documents", "ep_rag_chunks"]) {
			assert.ok(sql.includes(table), `${path} missing ${table}`);
		}
	}
	for (const path of ["src/lib/backups/tables.ts", "src/lib/backups/table-groups.ts"]) {
		assert.ok(read(path).includes("ep_rag_chunks"), `${path} missing ep_rag_chunks`);
	}
});
