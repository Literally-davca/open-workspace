import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-file-mentions-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	stdin: {
		contents: `
			export * as mentions from "./src/lib/workspace/file-mentions.ts";
			export * as menu from "./src/lib/context-menu-utils.ts";
		`,
		resolveDir: root,
		sourcefile: "file-mentions-test-entry.ts",
	},
	outfile: join(outDir, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
});

const { mentions, menu } = await import(pathToFileURL(join(outDir, "entry.mjs")).href);

test("file mention tokens parse without leaking a name", () => {
	assert.deepEqual(mentions.parseFileMentions("ahoj @[file:abc123] a @[file:def-456]!"), [
		{ type: "text", text: "ahoj " },
		{ type: "file", id: "abc123" },
		{ type: "text", text: " a " },
		{ type: "file", id: "def-456" },
		{ type: "text", text: "!" },
	]);
	assert.deepEqual(mentions.parseFileMentions("bez zmínky @jan"), [{ type: "text", text: "bez zmínky @jan" }]);
	// Malformed / oversized tokens stay plain text.
	assert.deepEqual(mentions.parseFileMentions("@[file:] @[file:has space]"), [
		{ type: "text", text: "@[file:] @[file:has space]" },
	]);
	assert.deepEqual(mentions.extractFileMentionIds("@[file:a] @[file:b] @[file:a]"), ["a", "b"]);
});

test("detectMentionQuery opens the picker only for a fresh @", () => {
	assert.deepEqual(mentions.detectMentionQuery("@roz", 4), { start: 0, query: "roz" });
	assert.deepEqual(mentions.detectMentionQuery("podívej @roz", 12), { start: 8, query: "roz" });
	assert.deepEqual(mentions.detectMentionQuery("podívej @", 9), { start: 8, query: "" });
	// E-mail addresses and finished tokens never reopen the picker.
	assert.equal(mentions.detectMentionQuery("jan@example.cz", 14), null);
	assert.equal(mentions.detectMentionQuery("@[file:abc] ", 12), null);
	assert.equal(mentions.detectMentionQuery("@roz pocet", 10), null);
	// Caret in the middle: only text before the caret counts.
	assert.deepEqual(mentions.detectMentionQuery("@rozpocet", 4), { start: 0, query: "roz" });
});

test("insert and remove round-trip", () => {
	const inserted = mentions.insertFileMention("podívej @roz prosím", 8, 12, "id1");
	assert.equal(inserted.text, "podívej @[file:id1]  prosím");
	assert.equal(inserted.caret, 8 + "@[file:id1] ".length);
	assert.equal(mentions.removeFileMention(inserted.text, "id1"), "podívej prosím");
	assert.equal(mentions.removeFileMention("@[file:id1] ", "id1"), "");
});

test("context menu position clamps and flips inside the viewport", () => {
	const viewport = { width: 1000, height: 800 };
	const size = { width: 240, height: 300 };
	assert.deepEqual(menu.clampMenuPosition(100, 100, size, viewport), { x: 100, y: 100 });
	// Bottom-right corner: flips to the other side of the cursor.
	assert.deepEqual(menu.clampMenuPosition(990, 790, size, viewport), { x: 750, y: 490 });
	// Menu larger than the viewport pins to the margin.
	assert.deepEqual(menu.clampMenuPosition(500, 400, { width: 1200, height: 900 }, viewport), { x: 8, y: 8 });
});

test("context menu keyboard navigation skips disabled and separators", () => {
	const disabled = [false, true, true, false];
	assert.equal(menu.moveMenuIndex(disabled, 0, 1), 3);
	assert.equal(menu.moveMenuIndex(disabled, 3, 1), 0);
	assert.equal(menu.moveMenuIndex(disabled, 0, -1), 3);
	assert.equal(menu.moveMenuIndex([true, true], -1, 1), -1);
	assert.equal(menu.edgeMenuIndex(disabled, "first"), 0);
	assert.equal(menu.edgeMenuIndex(disabled, "last"), 3);
	assert.equal(menu.typeaheadMenuIndex(["Otevřít", "Kopírovat", "Smazat"], [false, false, false], 0, "s"), 2);
	assert.equal(menu.typeaheadMenuIndex(["Otevřít", "Kopírovat"], [false, true], 0, "k"), -1);
});

test("mention display text hides the raw token and edits map back", () => {
	const label = (id) => ({ id1: "Rozpočet 2026.xlsx" })[id] ?? "soubor";
	const raw = "podívej @[file:id1] prosím";
	assert.equal(mentions.mentionDisplayText(raw, label), "podívej @Rozpočet 2026.xlsx prosím");
	// Typing after the mention keeps the token intact.
	assert.deepEqual(
		mentions.applyMentionDisplayEdit(raw, label, "podívej @Rozpočet 2026.xlsx prosím!"),
		{ text: "podívej @[file:id1] prosím!", rawCaret: raw.length + 1 },
	);
	// Backspacing into the label deletes the whole token, not one letter.
	assert.equal(
		mentions.applyMentionDisplayEdit(raw, label, "podívej @Rozpočet 2026.xls prosím").text,
		"podívej  prosím",
	);
	// Typing a fresh @query passes through unchanged.
	assert.deepEqual(
		mentions.applyMentionDisplayEdit("ahoj ", label, "ahoj @roz"),
		{ text: "ahoj @roz", rawCaret: 9 },
	);
});
