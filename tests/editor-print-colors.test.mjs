import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = await build({
	stdin: {
		contents: `
			export * from "./src/lib/workspace/print.ts";
			export * from "./src/lib/workspace/print-content.ts";
			export * from "./src/lib/workspace/color-palette.ts";
		`,
		resolveDir: root,
		sourcefile: "editor-print-entry.ts",
	},
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	write: false,
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const lib = await import(
	`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`
);
const {
	parsePageRange,
	resolvePrintPages,
	buildPrintDocument,
	chunkDocHtml,
	splitTopLevelBlocks,
	defaultPrintSettings,
	buildSheetPrintPages,
	buildSlidePrintPages,
	normalizeHexColor,
	COLOR_PALETTE,
} = lib;

test("parsePageRange parses lists and ranges, rejects garbage", () => {
	assert.deepEqual(parsePageRange("1, 3-5", 10), [0, 2, 3, 4]);
	assert.deepEqual(parsePageRange("2–3, 2", 10), [1, 2]);
	assert.deepEqual(parsePageRange("8-99", 10), [7, 8, 9]);
	assert.equal(parsePageRange("", 10), null);
	assert.equal(parsePageRange("abc", 10), null);
	assert.equal(parsePageRange("5-2", 10), null);
	assert.equal(parsePageRange("0", 10), null);
	assert.equal(parsePageRange("20", 10), null);
});

test("resolvePrintPages honours all/current/custom/selection", () => {
	const base = defaultPrintSettings("docs");
	assert.deepEqual(resolvePrintPages(base, 3, 1, false), [0, 1, 2]);
	assert.deepEqual(
		resolvePrintPages({ ...base, rangeMode: "current" }, 3, 9, false),
		[2],
	);
	assert.deepEqual(
		resolvePrintPages({ ...base, rangeMode: "custom", rangeText: "2" }, 3, 0, false),
		[1],
	);
	// Selection is the extra final page; absent selection prints nothing.
	assert.deepEqual(
		resolvePrintPages({ ...base, rangeMode: "selection" }, 4, 0, true),
		[3],
	);
	assert.equal(resolvePrintPages({ ...base, rangeMode: "selection" }, 3, 0, false), null);
});

test("buildPrintDocument applies orientation, margins, header/footer", () => {
	const settings = {
		...defaultPrintSettings("docs"),
		orientation: "landscape",
		margins: "narrow",
		headerEnabled: true,
		headerText: "{title}",
		footerText: "{page} / {pages} · {date}",
	};
	const html = buildPrintDocument({
		title: "Report <b>",
		pages: [
			{ label: "1", html: "<p>One</p>" },
			{ label: "2", html: "<p>Two</p>" },
		],
		settings,
		dateLabel: "17 Dec 2026",
	});
	assert.match(html, /@page \{ size: A4 landscape; margin: 0; \}/);
	assert.match(html, /width:297mm;height:210mm;padding:10mm/);
	assert.match(html, /Report &lt;b&gt;/);
	assert.match(html, /1 \/ 2 · 17 Dec 2026/);
	assert.match(html, /2 \/ 2 · 17 Dec 2026/);
	assert.equal((html.match(/class="ep-page"/g) ?? []).length, 2);
});

test("chunkDocHtml splits top-level blocks into pages", () => {
	assert.deepEqual(splitTopLevelBlocks("<h1>A</h1><p>B <strong>C</strong></p><hr><p>D</p>"), [
		"<h1>A</h1>",
		"<p>B <strong>C</strong></p>",
		"<hr>",
		"<p>D</p>",
	]);
	const paragraph = `<p>${"word ".repeat(120)}</p>`;
	const pages = chunkDocHtml(paragraph.repeat(6), 1000);
	assert.ok(pages.length >= 3, `expected several pages, got ${pages.length}`);
	assert.equal(chunkDocHtml("", 1000).length, 1);
});

test("buildSheetPrintPages chunks sheets and escapes values", () => {
	const cellData = {};
	for (let row = 0; row < 60; row += 1) {
		cellData[String(row)] = { 0: { v: row === 0 ? "<script>" : `r${row}` }, 1: { v: row } };
	}
	const snapshot = {
		sheetOrder: ["s1", "s2"],
		sheets: {
			s1: { name: "Data", cellData },
			s2: { name: "Notes", cellData: { 0: { 0: { v: "hi" } } } },
		},
		styles: {},
	};
	const { pages, activePageIndex } = buildSheetPrintPages(
		snapshot,
		defaultPrintSettings("sheets"),
		"s2",
	);
	// 60 rows in landscape = 3 blocks (26 rows each) + the second sheet.
	assert.equal(pages.length, 4);
	assert.equal(activePageIndex, 3);
	assert.equal(pages[3].current, true);
	assert.match(pages[0].html, /&lt;script&gt;/);
	assert.match(pages[0].label, /Data · A1:B26/);
});

test("buildSlidePrintPages renders theme, shapes and escaped text", () => {
	const pages = buildSlidePrintPages([
		{
			title: "Intro <x>",
			body: "line one\nline two",
			backgroundCss: "#1a1c20",
			titleColor: "#ffffff",
			bodyColor: "#e5e5e5",
			shapes: [{ kind: "ellipse", x: 10, y: 10, w: 20, h: 20, color: "#f00" }],
		},
	]);
	assert.equal(pages.length, 1);
	assert.match(pages[0].html, /Intro &lt;x&gt;/);
	assert.match(pages[0].html, /background:#1a1c20/);
	assert.match(pages[0].html, /border-radius:50%/);
	assert.match(pages[0].html, /background:#ff0000/);
});

test("buildSlidePrintPages carries linked charts as resolvable placeholders", () => {
	const pages = buildSlidePrintPages([
		{
			title: "Numbers",
			body: "",
			backgroundCss: "#ffffff",
			titleColor: "#202124",
			bodyColor: "#3c4043",
			charts: [
				{ id: "l1", sourceFileId: "sheet-1", chartId: "chart-1", title: "Revenue", sourceName: "Q1" },
			],
		},
	]);
	assert.match(pages[0].html, /ep-print-slide-charts/);
	assert.match(pages[0].html, /data-ep-linked-chart/);
	assert.match(pages[0].html, /data-source-file-id="sheet-1"/);
	assert.match(pages[0].html, /data-chart-id="chart-1"/);
});

test("colour palette is a full grid and hex parsing normalizes", () => {
	assert.ok(COLOR_PALETTE.length >= 8);
	for (const row of COLOR_PALETTE) {
		assert.equal(row.length, 12);
		for (const color of row) assert.match(color, /^#[0-9a-f]{6}$/);
	}
	assert.equal(normalizeHexColor("#F00"), "#ff0000");
	assert.equal(normalizeHexColor("1a73e8"), "#1a73e8");
	assert.equal(normalizeHexColor("#xyz"), null);
	assert.equal(normalizeHexColor("red"), null);
});
