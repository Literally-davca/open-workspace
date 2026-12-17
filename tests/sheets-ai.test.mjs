import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-sheets-ai-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `export * from "./src/lib/workspace/sheets-ai.ts";`,
		resolveDir: root,
		sourcefile: "sheets-ai-test-entry.ts",
		loader: "ts",
	},
	outfile,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});

const {
	parseAiFormula,
	isAiFormula,
	flattenAiInputs,
	validateCellAiInput,
	aiCacheKey,
	sanitizeAiCache,
	seedAiCacheFromSnapshot,
	inferSmartFill,
	parseTableProposal,
	parseChartProposal,
	parseSmartFillAiResult,
	isSafeGeneratedFormula,
	cellAiUserPrompt,
	smartFillUserPrompt,
	MAX_AI_PROMPT_CHARS,
} = await import(pathToFileURL(outfile).href);

test("=AI formula parsing: prompt, refs, literals, escaped quotes", () => {
	assert.deepEqual(parseAiFormula('=AI("summarise", A1)'), {
		prompt: "summarise",
		refs: ["A1"],
		literals: [],
	});
	assert.deepEqual(parseAiFormula('=ai( "categorise, please" , B2:B5 , "extra" , 42 )'), {
		prompt: "categorise, please",
		refs: ["B2:B5"],
		literals: ["extra", "42"],
	});
	assert.equal(parseAiFormula('=AI("say ""hi""", $A$1)').prompt, 'say "hi"');
	assert.deepEqual(parseAiFormula("=AI(\"x\", 'List 2'!A1)").refs, ["'List 2'!A1"]);
	assert.equal(parseAiFormula("=SUM(A1:A5)"), null);
	assert.equal(parseAiFormula("=AI(A1)"), null);
	assert.equal(parseAiFormula('=AI("")'), null);
	assert.equal(parseAiFormula('=AI("x", A1+1)'), null);
	assert.equal(parseAiFormula('=AI("unclosed, A1)'), null);
	assert.equal(isAiFormula('=AI("x")'), true);
	assert.equal(isAiFormula("=AIM(A1)"), false);
});

test("AI inputs flatten ranges and validate limits", () => {
	assert.deepEqual(flattenAiInputs(["a", [["b", 2], [null, true]]]), ["a", "b", "2", "", "true"]);
	assert.equal(validateCellAiInput("ok", ["a"]), null);
	assert.equal(validateCellAiInput("  ", []), "invalid_prompt");
	assert.equal(validateCellAiInput("x".repeat(MAX_AI_PROMPT_CHARS + 1), []), "prompt_too_long");
	assert.equal(validateCellAiInput("ok", ["x".repeat(8_001)]), "input_too_large");
	assert.equal(validateCellAiInput("ok", Array(201).fill("a")), "input_too_large");
});

test("AI cache key is stable per prompt+inputs and cache sanitises", () => {
	assert.equal(aiCacheKey("p", ["a", "b"]), aiCacheKey("p", ["a", "b"]));
	assert.notEqual(aiCacheKey("p", ["a"]), aiCacheKey("p", ["b"]));
	assert.notEqual(aiCacheKey("p", ["a"]), aiCacheKey("q", ["a"]));
	const key = aiCacheKey("p", ["a"]);
	assert.deepEqual(sanitizeAiCache({ [key]: { result: "r", at: 5 }, bad: { result: "x", at: 1 }, "ai-0123456789abcdef": { result: "", at: 1 } }), {
		[key]: { result: "r", at: 5 },
	});
	assert.deepEqual(sanitizeAiCache(null), {});
	assert.deepEqual(sanitizeAiCache([1, 2]), {});
});

test("cache seeds from last computed values, never from error text", () => {
	const snapshot = {
		sheets: {
			s1: {
				name: "List1",
				cellData: {
					0: { 0: { v: "great product" }, 1: { v: "positive", f: '=AI("categorise", A1)' } },
					1: { 0: { v: "meh" }, 1: { v: "#AI: provider failed", f: '=AI("categorise", A2)' } },
				},
			},
		},
	};
	const seeded = seedAiCacheFromSnapshot(snapshot, {});
	assert.equal(seeded[aiCacheKey("categorise", ["great product"])].result, "positive");
	assert.equal(seeded[aiCacheKey("categorise", ["meh"])], undefined);
});

test("Smart Fill extraction: first/last word, email parts, initials", () => {
	const names = inferSmartFill(
		[
			{ source: ["Jan Novák"], target: "Novák" },
			{ source: ["Petra Svobodová"], target: "Svobodová" },
		],
		[["Karel Dvořák"], ["Eva Malá"]],
	);
	assert.equal(names.kind, "extract");
	assert.deepEqual(names.values, ["Dvořák", "Malá"]);

	const domains = inferSmartFill(
		[
			{ source: ["jan@firma.cz"], target: "firma.cz" },
			{ source: ["petra@jina.eu"], target: "jina.eu" },
		],
		[["karel@treti.com"]],
	);
	assert.deepEqual(domains.values, ["treti.com"]);

	const initials = inferSmartFill(
		[{ source: ["Jan Novák"], target: "JN" }],
		[["Petra Svobodová"]],
	);
	assert.deepEqual(initials.values, ["PS"]);
});

test("Smart Fill join and case transforms", () => {
	const joined = inferSmartFill(
		[
			{ source: ["Jan", "Novák"], target: "Jan Novák" },
			{ source: ["Petra", "Svobodová"], target: "Petra Svobodová" },
		],
		[["Karel", "Dvořák"]],
	);
	assert.equal(joined.kind, "join");
	assert.deepEqual(joined.values, ["Karel Dvořák"]);

	const email = inferSmartFill(
		[{ source: ["jan", "firma.cz"], target: "jan@firma.cz" }],
		[["petra", "jina.eu"]],
	);
	assert.deepEqual(email.values, ["petra@jina.eu"]);

	const upper = inferSmartFill(
		[{ source: ["praha"], target: "PRAHA" }],
		[["brno"]],
	);
	assert.equal(upper.kind, "case");
	assert.deepEqual(upper.values, ["BRNO"]);
});

test("Smart Fill date and number reformatting", () => {
	const dates = inferSmartFill(
		[
			{ source: ["2026-01-05"], target: "5.1.2026" },
			{ source: ["2026-12-24"], target: "24.12.2026" },
		],
		[["2027-03-09"]],
	);
	assert.equal(dates.kind, "date-format");
	assert.deepEqual(dates.values, ["9.3.2027"]);

	const longDates = inferSmartFill(
		[{ source: ["5.1.2026"], target: "5. ledna 2026" }],
		[["24.12.2026"]],
	);
	assert.deepEqual(longDates.values, ["24. prosince 2026"]);

	const money = inferSmartFill(
		[
			{ source: [1234.5], target: "1 234,50 Kč" },
			{ source: [99], target: "99,00 Kč" },
		],
		[[2500000]],
	);
	assert.equal(money.kind, "number-format");
	assert.deepEqual(money.values, ["2 500 000,00 Kč"]);
});

test("Smart Fill categorisation: mapping and numeric threshold", () => {
	const mapping = inferSmartFill(
		[
			{ source: ["CZ"], target: "Česko" },
			{ source: ["SK"], target: "Slovensko" },
			{ source: ["CZ"], target: "Česko" },
		],
		[["SK"], ["DE"]],
	);
	assert.equal(mapping.kind, "categorize");
	assert.deepEqual(mapping.values, ["Slovensko", null]);

	const threshold = inferSmartFill(
		[
			{ source: [50], target: "malá" },
			{ source: [500], target: "velká" },
		],
		[[10], [900]],
	);
	assert.equal(threshold.kind, "categorize");
	assert.deepEqual(threshold.values, ["malá", "velká"]);
});

test("Smart Fill returns null when no deterministic pattern fits", () => {
	assert.equal(
		inferSmartFill(
			[{ source: ["the cat sat"], target: "kočka seděla" }],
			[["the dog ran"]],
		),
		null,
	);
	assert.equal(inferSmartFill([], [["x"]]), null);
	assert.equal(inferSmartFill([{ source: ["a"], target: "b" }], []), null);
});

test("table proposal parsing validates shape, caps and formulas", () => {
	const proposal = parseTableProposal(
		'Here:\n```json\n{"title":"Budget","columns":["Item","Amount"],"rows":[["Rent",15000],["Food",6000],["Total","=SUM(B2:B3)"],["Evil","=AI(\\"x\\")"],["Ext","=[Book]Sheet!A1"]]}\n```',
	);
	assert.equal(proposal.title, "Budget");
	assert.deepEqual(proposal.columns, ["Item", "Amount"]);
	assert.equal(proposal.rows[2][1], "=SUM(B2:B3)");
	// Unsafe formulas are demoted to plain text, never inserted as formulas.
	assert.ok(!String(proposal.rows[3][1]).startsWith("="));
	assert.ok(!String(proposal.rows[4][1]).startsWith("="));
	assert.equal(parseTableProposal("no json"), null);
	assert.equal(parseTableProposal('{"columns":[],"rows":[[1]]}'), null);
	assert.equal(isSafeGeneratedFormula("=SUM(B2:B3)"), true);
	assert.equal(isSafeGeneratedFormula('=AI("x")'), false);
	assert.equal(isSafeGeneratedFormula("=SUM(B2;B3)"), false);
	assert.equal(isSafeGeneratedFormula("=SUM(List2!B2:B3)"), false);
	// An empty header keeps its column instead of shifting cells left.
	const aligned = parseTableProposal('{"columns":["Item","","Amount"],"rows":[["Rent","x",15000]]}');
	assert.deepEqual(aligned.columns, ["Item", "", "Amount"]);
	assert.deepEqual(aligned.rows[0], ["Rent", "x", 15000]);
});

test("chart and smart-fill AI proposals parse with fallbacks", () => {
	assert.deepEqual(parseChartProposal('{"type":"line","title":"Sales","range":"A1:B13"}', "A1:B5"), {
		type: "line",
		title: "Sales",
		range: { startRow: 0, startCol: 0, endRow: 12, endCol: 1 },
		rangeText: "A1:B13",
	});
	// Invalid model range falls back to the user's selection.
	assert.equal(parseChartProposal('{"type":"pie","title":"x","range":"nope"}', "A1:B5").rangeText, "A1:B5");
	assert.equal(parseChartProposal('{"type":"scatter"}', "A1:B5"), null);
	assert.deepEqual(parseSmartFillAiResult('{"values":["a",null,3]}', 4), ["a", null, "3", null]);
	assert.equal(parseSmartFillAiResult('{"values":[null]}', 1), null);
});

test("prompts carry the data and mark it untrusted via system text", () => {
	assert.match(cellAiUserPrompt("categorise", ["great"]), /Instruction: categorise[\s\S]*1\. great/);
	assert.match(
		smartFillUserPrompt([{ source: ["Jan Novák"], target: "Novák" }], [["Petra Svobodová"]]),
		/Jan Novák => Novák[\s\S]*1\. Petra Svobodová/,
	);
});
