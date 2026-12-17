import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Bundle inside the repo so Node resolves node_modules for the external pdf-lib.
const dir = mkdtempSync(join(root, ".tmp-pdf-tools-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: { "pdf-tools": join(root, "src/lib/pdf-tools/pdf-tools.ts") },
	outdir: dir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	logLevel: "silent",
	external: ["@cantoo/pdf-lib"],
});
const tools = await import(pathToFileURL(join(dir, "pdf-tools.mjs")).href);
const {
	parsePageRanges,
	parsePageRangeGroups,
	toWinAnsiText,
	mergePdfs,
	splitPdf,
	reorderPages,
	rotatePdf,
	stampImage,
	addWatermarkText,
	addPageNumbers,
	protectPdf,
	unlockPdf,
	pdfNeedsPassword,
	pdfInfo,
	compressPdf,
	imagesToPdf,
	textToPdf,
	editPdf,
	addInvisibleTextLayer,
} = tools;

async function makePdf(pageTexts, title) {
	const doc = await PDFDocument.create();
	if (title) doc.setTitle(title);
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (const text of pageTexts) {
		doc.addPage([300, 400]).drawText(text, { x: 30, y: 350, size: 14, font });
	}
	return doc.save();
}

// 1x1 transparent PNG.
const PNG_1PX = Uint8Array.from(
	atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="),
	(c) => c.charCodeAt(0),
);

test("parsePageRanges parses ranges, open ends and dedupes", () => {
	assert.deepEqual(parsePageRanges("1-3, 5, 8-", 10), [0, 1, 2, 4, 7, 8, 9]);
	assert.deepEqual(parsePageRanges("2,2,1", 3), [0, 1]);
	assert.deepEqual(parsePageRanges("-2", 5), [0, 1]);
	assert.throws(() => parsePageRanges("", 5));
	assert.throws(() => parsePageRanges("0", 5));
	assert.throws(() => parsePageRanges("6", 5));
	assert.throws(() => parsePageRanges("3-2", 5));
	assert.throws(() => parsePageRanges("a", 5));
	assert.deepEqual(parsePageRangeGroups("1-2,4", 5), [[0, 1], [3]]);
});

test("toWinAnsiText simplifies Czech diacritics", () => {
	assert.equal(toWinAnsiText("Příliš žluťoučký kůň"), "Prílis zlutoucký kun");
	assert.equal(toWinAnsiText("ěščřžůňďť"), "escrzundt");
});

test("merge, split and reorder keep page counts and order", async () => {
	const a = await makePdf(["a1", "a2"], "Doc A");
	const b = await makePdf(["b1"]);
	const merged = await mergePdfs([{ bytes: a }, { bytes: b }]);
	assert.equal((await pdfInfo({ bytes: merged })).pageCount, 3);
	await assert.rejects(() => mergePdfs([{ bytes: a }]));

	const each = await splitPdf({ bytes: merged }, "doc", { kind: "each" });
	assert.equal(each.length, 3);
	assert.equal(each[0].name, "doc-p1.pdf");
	const ranges = await splitPdf({ bytes: merged }, "doc", { kind: "ranges", ranges: "1-2,3" });
	assert.deepEqual(ranges.map((r) => r.name), ["doc-p1-2.pdf", "doc-p3.pdf"]);
	assert.equal((await pdfInfo({ bytes: ranges[0].bytes })).pageCount, 2);
	const extract = await splitPdf({ bytes: merged }, "doc", { kind: "extract", ranges: "2-3" });
	assert.equal(extract.length, 1);
	assert.equal((await pdfInfo({ bytes: extract[0].bytes })).pageCount, 2);

	const reordered = await reorderPages({ bytes: merged }, [2, 0]);
	assert.equal((await pdfInfo({ bytes: reordered })).pageCount, 2);
	await assert.rejects(() => reorderPages({ bytes: merged }, []));
	await assert.rejects(() => reorderPages({ bytes: merged }, [9]));
});

test("rotate adds to the existing rotation, optionally per range", async () => {
	const bytes = await makePdf(["one", "two"]);
	const rotated = await rotatePdf({ bytes }, 90, "2");
	const doc = await PDFDocument.load(rotated);
	assert.equal(doc.getPage(0).getRotation().angle, 0);
	assert.equal(doc.getPage(1).getRotation().angle, 90);
	const again = await rotatePdf({ bytes: rotated }, 90);
	assert.equal((await PDFDocument.load(again)).getPage(1).getRotation().angle, 180);
});

test("watermark, page numbers, stamp and edit produce valid PDFs", async () => {
	const bytes = await makePdf(["one", "two"], "Original");
	const watermarked = await addWatermarkText({ bytes }, "DRAFT ěšč", { opacity: 0.3 });
	assert.equal((await pdfInfo({ bytes: watermarked })).pageCount, 2);
	const numbered = await addPageNumbers({ bytes }, { format: "{n} / {total}", skipFirstPage: true });
	assert.equal((await pdfInfo({ bytes: numbered })).pageCount, 2);
	const stamped = await stampImage({ bytes }, PNG_1PX, { pages: [1], position: "bottom-right", widthFraction: 0.3 });
	assert.equal((await pdfInfo({ bytes: stamped })).pageCount, 2);
	const edited = await editPdf(
		{ bytes },
		{
			order: [1, 0],
			addText: { page: 0, text: "Poznámka", x: 40, y: 40 },
			metadata: { title: "New title", author: "David", keywords: "a, b" },
		},
	);
	const info = await pdfInfo({ bytes: edited });
	assert.equal(info.title, "New title");
	assert.equal(info.author, "David");
});

test("protect encrypts with AES-256 and unlock removes it", async () => {
	const bytes = await makePdf(["secret"], "Secret doc");
	assert.equal(await pdfNeedsPassword(bytes), false);
	const protectedBytes = await protectPdf(
		{ bytes },
		{ userPassword: "open-me", permissions: { printing: false, copying: false } },
	);
	assert.equal(await pdfNeedsPassword(protectedBytes), true);
	await assert.rejects(() => pdfInfo({ bytes: protectedBytes }));
	await assert.rejects(() => unlockPdf(protectedBytes, "wrong"));
	const unlocked = await unlockPdf(protectedBytes, "open-me");
	assert.equal(await pdfNeedsPassword(unlocked), false);
	const info = await pdfInfo({ bytes: unlocked });
	assert.equal(info.pageCount, 1);
	// pdf-lib cannot read the Info dict back after decrypting, so metadata is lost.
	assert.equal(info.title, undefined);
	// Other tools accept the password inline.
	const merged = await mergePdfs([{ bytes: protectedBytes, password: "open-me" }, { bytes }]);
	assert.equal((await pdfInfo({ bytes: merged })).pageCount, 2);
});

test("compress re-encodes embedded JPEGs through the injected encoder", async () => {
	// Minimal valid JPEG (1x1) embedded in a page.
	const jpeg = Uint8Array.from(
		atob(
			"/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==",
		),
		(c) => c.charCodeAt(0),
	);
	const fromImage = await imagesToPdf([{ bytes: jpeg, type: "jpeg" }], { pageSize: "fit" });
	assert.equal((await pdfInfo({ bytes: fromImage })).pageCount, 1);

	let seen = 0;
	const result = await compressPdf(
		{ bytes: fromImage },
		{
			recompressJpeg: async (image) => {
				seen += 1;
				return image.slice(0, Math.floor(image.length / 2));
			},
		},
	);
	assert.equal(seen, 1);
	assert.equal(result.imagesRecompressed, 1);
	assert.ok(result.bytes.length < result.originalSize);
	assert.equal((await pdfInfo({ bytes: result.bytes })).pageCount, 1);

	const basic = await compressPdf({ bytes: fromImage });
	assert.equal(basic.imagesRecompressed, 0);
	assert.equal((await pdfInfo({ bytes: basic.bytes })).pageCount, 1);
});

test("imagesToPdf and textToPdf build documents", async () => {
	const images = await imagesToPdf(
		[
			{ bytes: PNG_1PX, type: "png" },
			{ bytes: PNG_1PX, type: "png" },
		],
		{ pageSize: "a4" },
	);
	assert.equal((await pdfInfo({ bytes: images })).pageCount, 2);
	await assert.rejects(() => imagesToPdf([]));

	const longText = Array.from({ length: 80 }, (_, i) => `Řádek ${i} s delším textem pro zalomení stránky.`).join("\n");
	const text = await textToPdf(longText, "Notes");
	const info = await pdfInfo({ bytes: text });
	assert.ok(info.pageCount >= 2);
	assert.equal(info.title, "Notes");
});

test("addInvisibleTextLayer keeps pages and accepts OCR word boxes", async () => {
	const bytes = await makePdf(["scan"]);
	const searchable = await addInvisibleTextLayer({ bytes }, [
		{ words: [{ text: "hello", x: 30, y: 40, width: 50, height: 14 }, { text: "ěšč", x: 90, y: 40, width: 30, height: 14 }] },
	]);
	assert.equal((await pdfInfo({ bytes: searchable })).pageCount, 1);
});
