import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-native-export-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "files.mjs");

await build({
	stdin: {
		contents: `export * from "./src/lib/workspace/files.ts";`,
		resolveDir: root,
		sourcefile: "native-export-test-entry.ts",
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
	WORKSPACE_MIME,
	nativeWorkspaceKind,
	workspaceDisplayName,
	createDocxFromHtml,
	createXlsxFromWorkbookJson,
	createUniverWorkbook,
} = await import(pathToFileURL(outfile).href);

/** Reads the stored (uncompressed) entries of a zip built by buildStoredZip. */
function unzipStored(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const decoder = new TextDecoder();
	const entries = new Map();
	let offset = 0;
	while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
		const size = view.getUint32(offset + 18, true);
		const nameLength = view.getUint16(offset + 26, true);
		const extraLength = view.getUint16(offset + 28, true);
		const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
		const dataStart = offset + 30 + nameLength + extraLength;
		entries.set(name, decoder.decode(bytes.subarray(dataStart, dataStart + size)));
		offset = dataStart + size;
	}
	return entries;
}

test("native kinds are recognised by extension and by MIME type, foreign office files are not native", () => {
	assert.equal(nativeWorkspaceKind("Zápis.epdoc", "application/octet-stream"), "doc");
	assert.equal(nativeWorkspaceKind("Rozpočet.EPSHEET", ""), "sheet");
	assert.equal(nativeWorkspaceKind("bez přípony", WORKSPACE_MIME.doc), "doc");
	assert.equal(nativeWorkspaceKind("bez přípony", WORKSPACE_MIME.sheet), "sheet");
	assert.equal(nativeWorkspaceKind("smlouva.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), null);
	// A legacy .pptx deck is not native until opening it migrates it to .openslides.
	assert.equal(nativeWorkspaceKind("prezentace.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), null);
	assert.equal(nativeWorkspaceKind("prezentace.openslides", "application/octet-stream"), "slide");
	assert.equal(nativeWorkspaceKind("Zápis.opendocs", "application/octet-stream"), "doc");
});

test("display name hides only the native extension", () => {
	assert.equal(workspaceDisplayName("Zápis ze schůzky.epdoc", WORKSPACE_MIME.doc), "Zápis ze schůzky");
	assert.equal(workspaceDisplayName("Rozpočet 2026.epsheet", WORKSPACE_MIME.sheet), "Rozpočet 2026");
	assert.equal(workspaceDisplayName("smlouva.docx", ""), "smlouva.docx");
	assert.equal(workspaceDisplayName("prezentace.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), "prezentace.pptx");
	assert.equal(workspaceDisplayName("prezentace.openslides", WORKSPACE_MIME.slide), "prezentace");
	assert.equal(workspaceDisplayName(".epdoc", WORKSPACE_MIME.doc), ".epdoc");
});

test("docx export carries headings, emphasis, lists and escaped text", () => {
	const entries = unzipStored(
		createDocxFromHtml(
			"<h1>Nadpis &amp; spol.</h1><p>Text <strong>tučně</strong> a <em>kurzívou</em>.</p>" +
				"<ul><li>první</li><li>druhá</li></ul><ol><li>krok</li></ol>" +
				"<table><tr><th>A</th><td>1 &lt; 2</td></tr></table><script>alert(1)</script>",
		),
	);
	assert.ok(entries.has("[Content_Types].xml"));
	assert.ok(entries.has("word/document.xml"));
	const document = entries.get("word/document.xml");
	assert.match(document, /Nadpis &amp; spol\./);
	assert.match(document, /<w:b\/>/);
	assert.match(document, /<w:i\/>/);
	assert.match(document, /• {2}<\/w:t><\/w:r><w:r><w:t[^>]*>první/);
	assert.match(document, /1\. {2}<\/w:t><\/w:r><w:r><w:t[^>]*>krok/);
	assert.match(document, /1 &lt; 2/);
	assert.doesNotMatch(document, /alert/);
});

test("xlsx export carries sheets, values and formulas", () => {
	const workbook = createUniverWorkbook("Rozpočet", {
		0: { 0: { v: "Kategorie" }, 1: { v: 120 } },
		1: { 0: { v: "Celkem" }, 1: { f: "=SUM(B1:B1)" } },
	});
	const entries = unzipStored(createXlsxFromWorkbookJson(JSON.stringify(workbook)));
	assert.ok(entries.has("xl/workbook.xml"));
	assert.match(entries.get("xl/workbook.xml"), /name="Sheet 1"/);
	const sheet = entries.get("xl/worksheets/sheet1.xml");
	assert.match(sheet, /<c r="A1" t="inlineStr"><is><t xml:space="preserve">Kategorie<\/t><\/is><\/c>/);
	assert.match(sheet, /<c r="B1"><v>120<\/v><\/c>/);
	assert.match(sheet, /<c r="B2"><f>SUM\(B1:B1\)<\/f><\/c>/);
});

test("xlsx export rejects non-workbook content", () => {
	assert.throws(() => createXlsxFromWorkbookJson("not json"));
	assert.throws(() => createXlsxFromWorkbookJson(JSON.stringify({ hello: 1 })), /Not a native spreadsheet/);
});
