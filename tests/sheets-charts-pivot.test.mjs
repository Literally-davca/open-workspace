import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-charts-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/workspace/sheets-charts.ts";
			export { createPptxFromSlides, extractSlidesFromPptx, createXlsxFromWorkbookJson } from "./src/lib/workspace/files.ts";
		`,
		resolveDir: root,
		sourcefile: "charts-test-entry.ts",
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
	parseA1Range,
	formatA1Range,
	sanitizeSheetCharts,
	sanitizeChartOptions,
	chartSeriesColor,
	chartTextOnBackground,
	extractGrid,
	chartDataFromGrid,
	computePivot,
	aggregateValues,
	pieSlices,
	toNumber,
	createPptxFromSlides,
	extractSlidesFromPptx,
	createXlsxFromWorkbookJson,
} = await import(pathToFileURL(outfile).href);

test("A1 ranges parse, normalize and format", () => {
	assert.deepEqual(parseA1Range("A1:B5"), { startRow: 0, startCol: 0, endRow: 4, endCol: 1 });
	assert.deepEqual(parseA1Range("B5:A1"), { startRow: 0, startCol: 0, endRow: 4, endCol: 1 });
	assert.deepEqual(parseA1Range("$C$3"), { startRow: 2, startCol: 2, endRow: 2, endCol: 2 });
	assert.deepEqual(parseA1Range("Sheet1!AA10:AB12"), { startRow: 9, startCol: 26, endRow: 11, endCol: 27 });
	assert.equal(parseA1Range("nonsense"), null);
	assert.equal(parseA1Range("A0:B2"), null);
	assert.equal(parseA1Range("A1:B99999"), null);
	assert.equal(formatA1Range({ startRow: 0, startCol: 0, endRow: 4, endCol: 1 }), "A1:B5");
	assert.equal(formatA1Range({ startRow: 2, startCol: 2, endRow: 2, endCol: 2 }), "C3");
});

test("chart specs are sanitized on load", () => {
	const charts = sanitizeSheetCharts([
		{ id: "a", type: "bar", title: "Tržby", sheetId: "sheet-01", range: { startRow: 4, startCol: 1, endRow: 0, endCol: 0 } },
		{ id: "b", type: "scatter", sheetId: "sheet-01", range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 } },
		{ id: "c", type: "pie", sheetId: "", range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 } },
		"junk",
	]);
	assert.equal(charts.length, 1);
	assert.deepEqual(charts[0].range, { startRow: 0, startCol: 0, endRow: 4, endCol: 1 });
	assert.deepEqual(sanitizeSheetCharts(undefined), []);
});

test("chart data uses header row and label column", () => {
	const data = chartDataFromGrid([
		["Měsíc", "Plán", "Skutečnost"],
		["Leden", 120, 110],
		["Únor", 140, "1 234,5"],
		["Březen", null, 90],
	]);
	assert.deepEqual(data.labels, ["Leden", "Únor", "Březen"]);
	assert.deepEqual(data.series.map((s) => s.name), ["Plán", "Skutečnost"]);
	assert.deepEqual(data.series[0].values, [120, 140, null]);
	assert.deepEqual(data.series[1].values, [110, 1234.5, 90]);
});

test("chart data without labels numbers the rows", () => {
	const data = chartDataFromGrid([
		[10, 20],
		[30, 40],
	]);
	assert.deepEqual(data.labels, ["1", "2"]);
	assert.equal(data.series.length, 2);
	assert.deepEqual(chartDataFromGrid([["a", "b"]]), { labels: [], series: [] });
});

test("extractGrid reads values from a workbook snapshot", () => {
	const snapshot = {
		sheets: {
			"sheet-01": { cellData: { 0: { 0: { v: "Kategorie" }, 1: { v: 5 } }, 1: { 0: { v: "A" } } } },
		},
	};
	assert.deepEqual(extractGrid(snapshot, "sheet-01", parseA1Range("A1:B2")), [
		["Kategorie", 5],
		["A", null],
	]);
	assert.deepEqual(extractGrid(snapshot, "missing", parseA1Range("A1:B1")), [[null, null]]);
});

test("toNumber accepts cs/en text numbers only", () => {
	assert.equal(toNumber(42), 42);
	assert.equal(toNumber("1 234,5"), 1234.5);
	assert.equal(toNumber("12 %"), 12);
	assert.equal(toNumber("abc"), null);
	assert.equal(toNumber(""), null);
	assert.equal(toNumber(true), null);
});

const pivotGrid = [
	["Kategorie", "Částka"],
	["Bydlení", 100],
	["Jídlo", 50],
	["Bydlení", 300],
	["Jídlo", null],
	["", 20],
	["Bydlení", "nečíslo"],
];

test("pivot sum groups, sorts and totals", () => {
	const result = computePivot(pivotGrid, { groupCol: 0, valueCol: 1, agg: "sum", emptyLabel: "(prázdné)" });
	assert.deepEqual(result.rows, [
		{ key: "(prázdné)", value: 20, count: 1 },
		{ key: "Bydlení", value: 400, count: 3 },
		{ key: "Jídlo", value: 50, count: 2 },
	]);
	assert.deepEqual(result.total, { value: 470, count: 6 });
});

test("pivot count counts non-empty values, avg averages numeric ones", () => {
	const counted = computePivot(pivotGrid, { groupCol: 0, valueCol: 1, agg: "count", emptyLabel: "(prázdné)" });
	assert.equal(counted.rows.find((r) => r.key === "Jídlo").value, 1);
	assert.equal(counted.rows.find((r) => r.key === "Bydlení").value, 3);
	assert.equal(counted.total.value, 5);

	const averaged = computePivot(pivotGrid, { groupCol: 0, valueCol: 1, agg: "avg", emptyLabel: "(prázdné)" });
	assert.equal(averaged.rows.find((r) => r.key === "Bydlení").value, 200);
	assert.equal(averaged.total.value, 470 / 4);
});

test("pivot without header and empty groups yield null aggregates", () => {
	const result = computePivot(
		[
			["A", null],
			["A", "x"],
		],
		{ groupCol: 0, valueCol: 1, agg: "avg", hasHeader: false },
	);
	assert.deepEqual(result.rows, [{ key: "A", value: null, count: 2 }]);
	assert.equal(aggregateValues([], "sum", 0), null);
	assert.equal(aggregateValues([], "count", 3), 3);
	assert.equal(aggregateValues([2, 4], "avg", 2), 3);
});

test("pie slices cover the circle and skip non-positive values", () => {
	const slices = pieSlices([1, 3, 0, -2, null]);
	assert.equal(slices.length, 2);
	assert.equal(slices[0].fraction, 0.25);
	assert.ok(Math.abs(slices[1].end - slices[0].start - Math.PI * 2) < 1e-9);
	assert.deepEqual(pieSlices([0, null]), []);
});

test("pptx round-trip keeps shapes, transition, animation and layout", () => {
	const slides = [
		{
			id: "s1",
			title: "Nadpis",
			body: "Text",
			notes: "",
			bg: "blue",
			align: "center",
			bodySize: "l",
			layout: "centered",
			transition: "fade",
			animation: "rise",
			shapes: [
				{ id: "sh1", kind: "rect", color: "#F9AB00", x: 10, y: 60, w: 22, h: 18 },
				{ id: "sh2", kind: "arrow", color: "#1a73e8", x: 40, y: 60, w: 24, h: 16 },
				{ id: "bad", kind: "star", color: "red", x: 0, y: 0, w: 10, h: 10 },
			],
		},
		{ id: "s2", title: "Druhý", body: "", notes: "", bg: "dark", transition: "zoom" },
	];
	const bytes = createPptxFromSlides(slides, "Deck.pptx");
	const text = Buffer.from(bytes).toString("utf8");
	// Native DrawingML shapes + transition for PowerPoint/LibreOffice.
	assert.match(text, /prst="rect"/);
	assert.match(text, /prst="rightArrow"/);
	assert.match(text, /<p:transition spd="med"><p:fade thruBlk="1"\/><\/p:transition>/);
	assert.match(text, /<p:transition spd="med"><p:zoom\/><\/p:transition>/);

	const restored = extractSlidesFromPptx(bytes, "Deck.pptx");
	assert.equal(restored[0].align, "center");
	assert.equal(restored[0].bodySize, "l");
	assert.equal(restored[0].layout, "centered");
	assert.equal(restored[0].transition, "fade");
	assert.equal(restored[0].animation, "rise");
	assert.equal(restored[0].shapes.length, 2);
	assert.equal(restored[0].shapes[0].color, "#f9ab00");
	assert.equal(restored[1].transition, "zoom");
	assert.equal(restored[1].shapes, undefined);
});

test("xlsx export still works for a workbook carrying chart specs", () => {
	const workbook = {
		sheetOrder: ["sheet-01"],
		sheets: { "sheet-01": { id: "sheet-01", name: "Sheet 1", cellData: { 0: { 0: { v: "A" }, 1: { v: 1 } } } } },
		epCharts: [
			{ id: "c1", type: "bar", title: "Graf", sheetId: "sheet-01", range: { startRow: 0, startCol: 0, endRow: 1, endCol: 1 } },
		],
	};
	const bytes = createXlsxFromWorkbookJson(JSON.stringify(workbook));
	assert.ok(Buffer.from(bytes).toString("utf8").includes("xl/worksheets/sheet1.xml"));
});

test("chart appearance options are sanitized and default safely", () => {
	const [chart] = sanitizeSheetCharts([
		{
			id: "a",
			type: "bar",
			title: "T",
			sheetId: "s1",
			range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2 },
			options: {
				background: "#0B3D2E",
				seriesColors: ["#FF0000", "red", null, null],
				showTitle: false,
				showLegend: "yes",
				description: "Popis",
				xAxisTitle: "Měsíc",
				junk: true,
			},
		},
	]);
	assert.deepEqual(chart.options, {
		background: "#0b3d2e",
		seriesColors: ["#ff0000"],
		showTitle: false,
		description: "Popis",
		xAxisTitle: "Měsíc",
	});
	assert.equal(sanitizeChartOptions({ background: "url(x)" }), undefined);
	assert.equal(sanitizeChartOptions(null), undefined);
	assert.equal(chartSeriesColor(chart.options, 0), "#ff0000");
	assert.equal(chartSeriesColor(chart.options, 1), "#e8710a");
	assert.equal(chartSeriesColor(undefined, 8), "#1a73e8");
	assert.equal(chartTextOnBackground("#0b3d2e"), "#ffffff");
	assert.equal(chartTextOnBackground("#ffffff"), "#202124");
	assert.equal(chartTextOnBackground(undefined), undefined);
});
