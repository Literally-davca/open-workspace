import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import { build } from "esbuild";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "open-workspace-binary-text-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		dft: join(root, "src/lib/agent/drive-file-text.ts"),
		rag: join(root, "src/lib/rag/core.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
	tsconfig: join(root, "tsconfig.json"), logLevel: "silent",
});
const { driveFileText } = await import(pathToFileURL(join(dir, "dft.mjs")).href);
const { chunkDocument, citationFor } = await import(pathToFileURL(join(dir, "rag.mjs")).href);

/** Minimal deflate zip writer with a central directory (what Office files are). */
function crc32(buf) {
	let table = crc32.table;
	if (!table) {
		table = crc32.table = [];
		for (let n = 0; n < 256; n += 1) {
			let c = n;
			for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			table[n] = c >>> 0;
		}
	}
	let crc = 0xffffffff;
	for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
	const parts = [];
	const central = [];
	let offset = 0;
	for (const [name, text] of entries) {
		const data = Buffer.from(text);
		const compressed = deflateRawSync(data);
		const nameBytes = Buffer.from(name);
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
		local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18);
		local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
		parts.push(local, nameBytes, compressed);
		const cen = Buffer.alloc(46);
		cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10);
		cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(compressed.length, 20);
		cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nameBytes.length, 28); cen.writeUInt32LE(offset, 42);
		central.push(cen, nameBytes);
		offset += 30 + nameBytes.length + compressed.length;
	}
	const centralBuffer = Buffer.concat(central);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralBuffer.length, 12); eocd.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...parts, centralBuffer, eocd]));
}

test("docx paragraphs, tabs and entities extract as document text", async () => {
	const bytes = zip([["word/document.xml",
		`<?xml version="1.0"?><w:document xmlns:w="urn:x"><w:body>` +
		`<w:p><w:r><w:t>Bydlím v Brně</w:t></w:r><w:r><w:t xml:space="preserve"> a pracuji z domova.</w:t></w:r></w:p>` +
		`<w:p><w:r><w:t>Sloupec</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>hodnota &amp; konec</w:t></w:r></w:p>` +
		`</w:body></w:document>`]]);
	const result = await driveFileText("poznamky.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes);
	assert.equal(result.kind, "doc");
	assert.match(result.text, /Bydlím v Brně a pracuji z domova\./);
	assert.match(result.text, /Sloupec\thodnota & konec/);
});

test("xlsx shared strings, sheet names and sparse cells extract as sheet text", async () => {
	const bytes = zip([
		["xl/workbook.xml", `<workbook xmlns:r="urn:x"><sheets><sheet name="Rozpočet" sheetId="1" r:id="rId1"/></sheets></workbook>`],
		["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`],
		["xl/sharedStrings.xml", `<sst><si><t>Položka</t></si><si><t>Částka</t></si><si><t>Nájem</t></si></sst>`],
		["xl/worksheets/sheet1.xml", `<worksheet><sheetData>` +
			`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>` +
			`<row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>15000</v></c></row>` +
			`</sheetData></worksheet>`],
	]);
	const result = await driveFileText("rozpocet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes);
	assert.equal(result.kind, "sheet");
	assert.match(result.text, /Sheet: Rozpočet\nPoložka\tČástka\nNájem\t\t15000/);
});

test("third-party compressed pptx extracts slides with citable headings", async () => {
	const bytes = zip([
		["ppt/slides/slide2.xml", `<p:sld xmlns:a="urn:x"><a:p><a:r><a:t>Závěr</a:t></a:r></a:p></p:sld>`],
		["ppt/slides/slide1.xml", `<p:sld xmlns:a="urn:x"><a:p><a:r><a:t>Úvodní slide</a:t></a:r></a:p><a:p><a:r><a:t>Body textu</a:t></a:r></a:p></p:sld>`],
	]);
	const result = await driveFileText("prezentace.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", bytes);
	assert.equal(result.kind, "slide");
	assert.match(result.text, /Slide 1: Úvodní slide\nBody textu/);
	assert.match(result.text, /Slide 2: Závěr/);
});

test("odt and ods extract through content.xml", async () => {
	const odt = zip([["content.xml",
		`<office:document-content xmlns:text="urn:x"><office:body><office:text>` +
		`<text:h>Nadpis dokumentu</text:h><text:p>První odstavec <text:span>se spanem</text:span>.</text:p>` +
		`</office:text></office:body></office:document-content>`]]);
	const doc = await driveFileText("dokument.odt", "application/vnd.oasis.opendocument.text", odt);
	assert.equal(doc.kind, "doc");
	assert.match(doc.text, /Nadpis dokumentu\n\nPrvní odstavec se spanem\./);

	const ods = zip([["content.xml",
		`<office:document-content xmlns:text="urn:x" xmlns:table="urn:y"><office:body><office:spreadsheet>` +
		`<table:table table:name="Data"><table:table-row>` +
		`<table:table-cell><text:p>Jméno</text:p></table:table-cell><table:table-cell><text:p>David</text:p></table:table-cell>` +
		`</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`]]);
	const sheet = await driveFileText("data.ods", "application/vnd.oasis.opendocument.spreadsheet", ods);
	assert.equal(sheet.kind, "sheet");
	assert.match(sheet.text, /Sheet: Data\nJméno\tDavid/);
});

test("rtf paragraphs, unicode escapes and code page bytes extract", async () => {
	// \u345? is ř with '?' fallback; \'9a is š in windows-1250.
	const rtf = "{\\rtf1\\ansi\\ansicpg1250\\deff0 {\\fonttbl {\\f0 Arial;}} Prvn\\u237? odstavec \\'9a\\'9a.\\par Druh\\u253? \\u345?\\u225?dek.}";
	const result = await driveFileText("poznamka.rtf", "application/rtf", new TextEncoder().encode(rtf));
	assert.equal(result.kind, "doc");
	assert.match(result.text, /První odstavec šš\./);
	assert.match(result.text, /Druhý řádek\./);
	assert.ok(!result.text.includes("Arial"));
});

test("pdf text layer extracts page by page for strana citations", async () => {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const first = doc.addPage([400, 400]);
	first.drawText("Smlouva o najmu, strana jedna", { x: 50, y: 350, font, size: 12 });
	first.drawText("Vypovedni lhuta je tri mesice.", { x: 50, y: 330, font, size: 12 });
	doc.addPage([400, 400]); // blank page keeps its page number
	const third = doc.addPage([400, 400]);
	third.drawText("Treti strana smlouvy", { x: 50, y: 350, font, size: 12 });
	const bytes = await doc.save();

	const result = await driveFileText("smlouva.pdf", "application/pdf", bytes);
	assert.equal(result.kind, "pdf");
	assert.match(result.text, /Smlouva o najmu, strana jedna\nVypovedni lhuta je tri mesice\./);
	// Form feeds carry the page structure into the RAG chunker.
	const chunks = chunkDocument(result.text);
	const thirdChunk = chunks.find((chunk) => chunk.text.includes("Treti strana"));
	assert.equal(thirdChunk.section, "strana 3");
	assert.equal(citationFor("smlouva.pdf", thirdChunk.section), "[smlouva.pdf, strana 3]");
});

test("pdf ToUnicode CMap and TJ kerning decode subset-font text", async () => {
	// Hand-built PDF: Type0 font, 2-byte codes, ToUnicode mapping to Czech,
	// TJ array with a large negative adjustment standing for a word gap.
	const cmap = [
		"/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
		"1 begincodespacerange <0000> <FFFF> endcodespacerange",
		"4 beginbfchar",
		"<0001> <0159>", // ř
		"<0002> <0065>", // e
		"<0003> <0161>", // š
		"<0004> <0069>", // i
		"endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
	].join("\n");
	const content = "BT /F1 12 Tf 50 350 Td [<00010002> -300 <00030004>] TJ ET";
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type0 /BaseFont /Subset /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
		`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Subset /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R >>",
		`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
		"<< /Type /FontDescriptor /FontName /Subset /Flags 4 /FontBBox [0 0 1000 1000] /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
	];
	let pdf = "%PDF-1.5\n";
	const offsets = [];
	objects.forEach((body, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xrefAt = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
	const result = await driveFileText("subset.pdf", "application/pdf", new TextEncoder().encode(pdf));
	assert.equal(result.kind, "pdf");
	assert.equal(result.text.trim(), "ře ši");
});

test("legacy OLE binaries and textless PDFs stay unreadable, never garbage", async () => {
	const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3, 4]);
	assert.equal(await driveFileText("stary.doc", "application/msword", ole), null);
	assert.equal(await driveFileText("stary.xls", "application/vnd.ms-excel", ole), null);

	const doc = await PDFDocument.create();
	doc.addPage([200, 200]);
	assert.equal(await driveFileText("sken.pdf", "application/pdf", await doc.save()), null);
	assert.equal(await driveFileText("rozbity.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.5 garbage")), null);
});

test("extraction honours the character cap and reports truncation", async () => {
	const paragraphs = Array.from({ length: 50 }, (_, index) =>
		`<w:p><w:r><w:t>Odstavec ${index} ${"slovo ".repeat(30)}</w:t></w:r></w:p>`).join("");
	const bytes = zip([["word/document.xml", `<w:document xmlns:w="urn:x"><w:body>${paragraphs}</w:body></w:document>`]]);
	const result = await driveFileText("dlouhy.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes, 500);
	assert.ok(result.text.length <= 500);
	assert.equal(result.truncated, true);
});
