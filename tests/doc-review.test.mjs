import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-doc-review-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/workspace/doc-review.ts")],
	outfile: join(outDir, "doc-review.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
});

const {
	sanitizeAnchor,
	anchorLabel,
	extractMentions,
	mentionSlug,
	mentionMatchesPerson,
	htmlToPlainText,
	decodeHtmlEntities,
	sheetJsonToPlainText,
	contentToPlainText,
	diffText,
	trimDiffContext,
	findMatches,
	replaceAllInText,
	applySuggestionToText,
} = await import(pathToFileURL(join(outDir, "doc-review.mjs")).href);

test("anchors: text/cell/slide validate, junk is rejected", () => {
	assert.deepEqual(sanitizeAnchor({ kind: "text", quote: "  hello   world ", from: 3, to: 14 }), {
		kind: "text",
		quote: "hello world",
		prefix: undefined,
		suffix: undefined,
		from: 3,
		to: 14,
	});
	assert.equal(sanitizeAnchor({ kind: "text", quote: "   " }), null);
	assert.deepEqual(sanitizeAnchor({ kind: "cell", sheet: "List1", cell: "b3" }), {
		kind: "cell",
		sheet: "List1",
		cell: "B3",
		quote: undefined,
	});
	assert.equal(sanitizeAnchor({ kind: "cell", cell: "not-a-cell" }), null);
	assert.equal(sanitizeAnchor({ kind: "slide", slideIndex: 2, quote: "Title" }).slideIndex, 2);
	assert.equal(sanitizeAnchor({ kind: "slide" }), null);
	assert.equal(sanitizeAnchor({ kind: "nope" }), null);
	assert.equal(sanitizeAnchor("text"), null);
	assert.equal(anchorLabel({ kind: "cell", sheet: "Data", cell: "C7" }), "Data!C7");
	assert.equal(anchorLabel({ kind: "document" }), null);
	assert.equal(decodeHtmlEntities("a &#999999999; b &#x110000; c &#65;"), "a &#999999999; b &#x110000; c A");
});

test("mentions: extraction, slugs and person matching", () => {
	assert.deepEqual(extractMentions("Ahoj @jan-novak a @eva@example.cz, mrkni na to (@jan-novak)"), [
		"jan-novak",
		"eva@example.cz",
	]);
	assert.deepEqual(extractMentions("email me at home@example.cz"), []);
	assert.equal(mentionSlug("Jan Novák"), "jan-novak");
	const person = { name: "Jan Novák", email: "jan.novak@example.cz" };
	assert.equal(mentionMatchesPerson("jan-novak", person), true);
	assert.equal(mentionMatchesPerson("jan.novak", person), true);
	assert.equal(mentionMatchesPerson("jan.novak@example.cz", person), true);
	assert.equal(mentionMatchesPerson("eva", person), false);
});

test("plain text: HTML and Univer JSON become readable, unknown JSON refused", () => {
	assert.equal(
		htmlToPlainText("<h1>Nadpis</h1><p>První &amp; druhý</p><ul><li>jedna</li><li>dva</li></ul>"),
		"Nadpis\n\nPrvní & druhý\n\njedna\n\ndva",
	);
	const sheet = JSON.stringify({
		sheetOrder: ["s1"],
		sheets: {
			s1: {
				name: "Rozpočet",
				cellData: {
					0: { 0: { v: "Položka" }, 1: { v: "Cena" } },
					1: { 0: { v: "Káva" }, 1: { v: 120 } },
				},
			},
		},
	});
	assert.equal(sheetJsonToPlainText(sheet), "Rozpočet\nPoložka\tCena\nKáva\t120");
	assert.equal(contentToPlainText(sheet, "sheet"), "Rozpočet\nPoložka\tCena\nKáva\t120");
	assert.equal(contentToPlainText('{"some":"json"}', null), null);
	assert.equal(contentToPlainText("<p>Text</p>", "doc"), "Text");
	assert.equal(contentToPlainText("prostý text", "text"), "prostý text");
});

test("diff: added/removed/changed words in plain language data", () => {
	const diff = diffText("Kočka sedí na střeše.", "Kočka spí na teplé střeše.");
	assert.equal(diff.changed, true);
	assert.equal(diff.addedWords, 2); // spí, teplé
	assert.equal(diff.removedWords, 1); // sedí
	const added = diff.segments.filter((s) => s.type === "add").map((s) => s.text).join("");
	const removed = diff.segments.filter((s) => s.type === "remove").map((s) => s.text).join("");
	assert.match(added, /spí/);
	assert.match(added, /teplé/);
	assert.match(removed, /sedí/);
	// Reconstructing both sides from the segments must round-trip.
	assert.equal(diff.segments.filter((s) => s.type !== "add").map((s) => s.text).join(""), "Kočka sedí na střeše.");
	assert.equal(diff.segments.filter((s) => s.type !== "remove").map((s) => s.text).join(""), "Kočka spí na teplé střeše.");

	const same = diffText("beze změny", "beze změny");
	assert.equal(same.changed, false);
	assert.equal(same.addedWords + same.removedWords, 0);

	const fresh = diffText("", "nový dokument");
	assert.equal(fresh.addedWords, 2);
	assert.equal(fresh.removedWords, 0);
});

test("diff: long unchanged context is trimmed with ellipsis", () => {
	const filler = Array.from({ length: 60 }, (_, i) => `slovo${i}`).join(" ");
	const diff = diffText(`${filler} staré ${filler}`, `${filler} nové ${filler}`);
	const trimmed = trimDiffContext(diff.segments, 5);
	const sameText = trimmed.filter((s) => s.type === "same").map((s) => s.text).join(" ");
	assert.match(sameText, /…/);
	assert.ok(sameText.length < filler.length);
	assert.ok(trimmed.some((s) => s.type === "add" && s.text.includes("nové")));
});

test("find/replace: case, whole word, replace all", () => {
	assert.equal(findMatches("Kočka a kočka a KOČKA", "kočka").length, 3);
	assert.equal(findMatches("Kočka a kočka", "kočka", { caseSensitive: true }).length, 1);
	assert.equal(findMatches("les lesník les", "les", { wholeWord: true }).length, 2);
	assert.deepEqual(replaceAllInText("a b a b a", "a", "x"), { text: "x b x b x", count: 3 });
	assert.deepEqual(replaceAllInText("nic tu není", "xyz", "x"), { text: "nic tu není", count: 0 });
	assert.equal(findMatches("cena 1.5 a 125", "1.5").length, 1); // dot is literal
});

test("suggestions: replace, delete, insert after anchor, stale refused", () => {
	assert.deepEqual(
		applySuggestionToText("Rychlá hnědá liška", { original: "hnědá", replacement: "červená" }),
		{ ok: true, text: "Rychlá červená liška" },
	);
	assert.deepEqual(
		applySuggestionToText("Rychlá hnědá liška", { original: "hnědá ", replacement: "" }),
		{ ok: true, text: "Rychlá liška" },
	);
	assert.deepEqual(
		applySuggestionToText("Konec věty.", {
			original: "",
			replacement: " Další věta.",
			anchor: { kind: "text", quote: "Konec věty." },
		}),
		{ ok: true, text: "Konec věty. Další věta." },
	);
	assert.deepEqual(
		applySuggestionToText("Úplně jiný text", { original: "hnědá", replacement: "červená" }),
		{ ok: false, reason: "stale" },
	);
	assert.deepEqual(
		applySuggestionToText("Text", { original: "", replacement: "x" }),
		{ ok: false, reason: "stale" },
	);
	// Anchor prefix disambiguates repeated passages.
	const repeated = "první cíl a druhý cíl";
	const applied = applySuggestionToText(repeated, {
		original: "cíl",
		replacement: "bod",
		anchor: { kind: "text", quote: "cíl", prefix: "druhý" },
	});
	assert.deepEqual(applied, { ok: true, text: "první cíl a druhý bod" });
});
