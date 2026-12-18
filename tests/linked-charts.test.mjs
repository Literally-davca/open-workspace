import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-linked-charts-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "bundle.mjs");

await build({
	stdin: {
		contents: `
			export * from "./src/lib/workspace/linked-chart.ts";
			export { chartDataFromGrid } from "./src/lib/workspace/sheets-charts.ts";
			export { createPptxFromSlides, extractSlidesFromPptx, sanitizeSlides } from "./src/lib/workspace/files.ts";
		`,
		resolveDir: root,
		sourcefile: "linked-charts-test-entry.ts",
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
	sanitizeLinkedChartRef,
	sanitizeLinkedChartRefs,
	linkedChartPlaceholderHtml,
	extractLinkedChartRefs,
	replaceLinkedChartPlaceholders,
	buildChartSvg,
	chartDownloadName,
	chartDataFromGrid,
	createPptxFromSlides,
	extractSlidesFromPptx,
	sanitizeSlides,
} = await import(pathToFileURL(outfile).href);

test("linked chart refs are sanitized on load", () => {
	assert.deepEqual(
		sanitizeLinkedChartRef({ id: "l1", sourceFileId: "file-1", chartId: "chart-1", title: "Sales", sourceName: "Q1" }),
		{ id: "l1", sourceFileId: "file-1", chartId: "chart-1", title: "Sales", sourceName: "Q1" },
	);
	assert.equal(sanitizeLinkedChartRef({ chartId: "c" }), null);
	assert.equal(sanitizeLinkedChartRef({ sourceFileId: "f" }), null);
	assert.equal(sanitizeLinkedChartRef("nope"), null);
	assert.equal(sanitizeLinkedChartRef(null), null);
	// Blank snapshots drop out; ids are capped.
	const ref = sanitizeLinkedChartRef({ sourceFileId: "f".repeat(200), chartId: "c", title: "  " });
	assert.equal(ref.sourceFileId.length, 128);
	assert.equal(ref.title, undefined);
	assert.equal(sanitizeLinkedChartRefs("nope"), undefined);
	assert.equal(sanitizeLinkedChartRefs([{ bad: true }]), undefined);
	assert.equal(sanitizeLinkedChartRefs([{ sourceFileId: "f", chartId: "c" }]).length, 1);
});

const grid = [
	["Month", "Revenue", "Costs"],
	["Jan", 10, 4],
	["Feb", 20, 6],
	["Mar", 15, 5],
];

test("chart SVG export is a standalone document for bar/line/pie", () => {
	const data = chartDataFromGrid(grid);
	for (const type of ["bar", "line", "pie"]) {
		const svg = buildChartSvg({ type, title: "Q1 <sales> & costs" }, data, { locale: "en-US" });
		assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
		assert.match(svg, /<\/svg>$/);
		assert.match(svg, /Q1 &lt;sales&gt; &amp; costs/);
		assert.doesNotMatch(svg, /NaN|undefined/);
	}
	const bar = buildChartSvg({ type: "bar", title: "T" }, data, { locale: "en-US" });
	assert.equal((bar.match(/<rect/g) ?? []).length >= 6, true); // bg + 6 bars (+legend)
	assert.match(bar, /Jan · Revenue: 10/);
	const pie = buildChartSvg({ type: "pie", title: "T" }, data, { locale: "en-US" });
	assert.match(pie, /<path/);
	assert.match(pie, /Jan: 10 \(22\.22 %\)/);
	const empty = buildChartSvg({ type: "bar", title: "" }, { labels: [], series: [] }, { noDataLabel: "No data" });
	assert.match(empty, /No data/);
});

test("download names are filesystem-safe", () => {
	assert.equal(chartDownloadName("Q1: sales/costs?"), "Q1- sales-costs-");
	assert.equal(chartDownloadName("   "), "chart");
	assert.equal(chartDownloadName("Graf tržeb"), "Graf tržeb");
});

test("linked charts survive the PPTX round-trip and slide sanitizing", () => {
	const slides = [
		{
			id: "slide-1",
			title: "Report",
			body: "Numbers",
			notes: "",
			bg: "dark",
			charts: [
				{ id: "l1", sourceFileId: "sheet-1", chartId: "chart-1", title: "Revenue", sourceName: "Q1 data" },
			],
		},
	];
	const bytes = createPptxFromSlides(slides, "Report");
	const extracted = extractSlidesFromPptx(bytes, "Report.pptx");
	assert.deepEqual(extracted[0].charts, slides[0].charts);
	// Other PPTX readers see a labelled placeholder, not chart data.
	const xml = new TextDecoder().decode(bytes);
	assert.match(xml, /\[Linked chart: Revenue — Q1 data\]/);

	const clean = sanitizeSlides([
		{ ...slides[0], charts: [...slides[0].charts, { sourceFileId: "", chartId: "x" }, "junk"] },
	]);
	assert.deepEqual(clean[0].charts, slides[0].charts);
});

test("print placeholders round-trip and swap in the rendered chart", () => {
	const ref = {
		id: "l1",
		sourceFileId: "sheet-1",
		chartId: "chart-1",
		title: "Monthly budget: Planned vs Actual",
		sourceName: "Monthly budget",
	};
	const html = `<p>Intro</p>${linkedChartPlaceholderHtml(ref)}<p>Outro</p>`;
	assert.match(html, /\[Linked chart: Monthly budget: Planned vs Actual — Monthly budget\]/);
	assert.deepEqual(extractLinkedChartRefs(html), [ref]);
	// Resolved: placeholder becomes the chart markup, text around it stays.
	const resolved = replaceLinkedChartPlaceholders(html, (found) =>
		found.chartId === "chart-1" ? '<figure class="ep-print-linked-chart"><svg></svg></figure>' : null,
	);
	assert.match(resolved, /<figure class="ep-print-linked-chart"><svg><\/svg><\/figure>/);
	assert.doesNotMatch(resolved, /Linked chart:/);
	// Unresolved (no access / missing): placeholder survives untouched.
	assert.equal(replaceLinkedChartPlaceholders(html, () => null), html);
	// The Docs node serialization (attributes in its own order) parses too.
	const docsHtml =
		'<div data-ep-linked-chart="" data-ref-id="l2" data-source-file-id="sheet-2" data-chart-id="c2" data-title="A &amp; B"><p>[Linked chart: A &amp; B]</p></div>';
	assert.deepEqual(extractLinkedChartRefs(docsHtml), [
		{ id: "l2", sourceFileId: "sheet-2", chartId: "c2", title: "A & B", sourceName: undefined },
	]);
});

test("chart SVG export follows appearance options", () => {
	const data = chartDataFromGrid([
		["Měsíc", "Plán", "Skutečnost"],
		["Leden", 120, 110],
		["Únor", 140, 90],
	]);
	const svg = buildChartSvg(
		{
			type: "bar",
			title: "Skrytý název",
			options: {
				background: "#0b3d2e",
				seriesColors: ["#ff0000"],
				showTitle: false,
				description: "Popis grafu",
				showLegend: false,
				showDataLabels: true,
				showAxisLabels: false,
				showGridlines: false,
				xAxisTitle: "Měsíc",
				yAxisTitle: "Kč",
			},
		},
		data,
		{ locale: "en-US" },
	);
	assert.match(svg, /fill="#0b3d2e"/);
	assert.match(svg, /fill="#ff0000"/);
	assert.doesNotMatch(svg, /Skrytý název<\/text>/);
	assert.match(svg, /Popis grafu/);
	assert.match(svg, />120<\/text>/);
	assert.doesNotMatch(svg, />Leden<\/text>/);
	assert.match(svg, />Měsíc<\/text>/);
	assert.match(svg, />Kč<\/text>/);
	// Legend off: series names only remain in bar tooltips, not legend text.
	assert.doesNotMatch(svg, />Plán<\/text>/);
});
