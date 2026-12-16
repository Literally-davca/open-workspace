import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-smart-replies-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: { utils: join(root, "src/lib/smart-replies/smart-reply-utils.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
});
const utils = await import(pathToFileURL(join(outDir, "utils.mjs")).href);

test("parseSmartReplies reads the requested JSON shape", () => {
	assert.deepEqual(
		utils.parseSmartReplies('{"replies": ["Ano, platí.", "Bohužel nemůžu.", "Pošlete prosím detaily."]}'),
		["Ano, platí.", "Bohužel nemůžu.", "Pošlete prosím detaily."],
	);
});

test("parseSmartReplies tolerates code fences, bare arrays and line lists", () => {
	assert.deepEqual(utils.parseSmartReplies('```json\n["One", "Two"]\n```'), ["One", "Two"]);
	assert.deepEqual(
		utils.parseSmartReplies("1. Sounds good\n2. Not for me\n- Tell me more"),
		["Sounds good", "Not for me", "Tell me more"],
	);
});

test("parseSmartReplies dedupes, caps at three and truncates long suggestions", () => {
	const replies = utils.parseSmartReplies(JSON.stringify({
		replies: ["Same", "same", "Second", "Third", "Fourth", "x".repeat(900)],
	}));
	assert.deepEqual(replies, ["Same", "Second", "Third"]);
	const [long] = utils.parseSmartReplies(JSON.stringify({ replies: ["x".repeat(900)] }));
	assert.equal(long.length, utils.SMART_REPLY_MAX_CHARS);
	assert.ok(long.endsWith("…"));
});

test("parseSmartReplies returns nothing for empty or junk answers", () => {
	assert.deepEqual(utils.parseSmartReplies(""), []);
	assert.deepEqual(utils.parseSmartReplies('{"replies": []}'), []);
	assert.deepEqual(utils.parseSmartReplies('{"other": true}'), []);
});

test("buildSmartReplyPrompt carries sender, subject and a capped body", () => {
	const prompt = utils.buildSmartReplyPrompt({
		subject: "Schůzka",
		fromAddr: "anna@example.org",
		bodyText: "y".repeat(utils.SMART_REPLY_MAX_BODY_CHARS + 500),
		language: "cs",
	});
	assert.match(prompt, /From: anna@example\.org/);
	assert.match(prompt, /Subject: Schůzka/);
	assert.ok(prompt.length < utils.SMART_REPLY_MAX_BODY_CHARS + 300);
	assert.match(prompt, /interface language is cs/);
	const noSubject = utils.buildSmartReplyPrompt({ subject: null, fromAddr: "a@b.c", bodyText: "Hi" });
	assert.match(noSubject, /Subject: \(no subject\)/);
});
