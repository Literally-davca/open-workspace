import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(path, "utf8");
const en = JSON.parse(read("src/lib/i18n/en.json"));
const cs = JSON.parse(read("public/locales/cs.json"));

// David, 2026-12-20: PDF tools in Drive are now "Tools", split by input
// type (PDF, image, text/document, audio, video, archive, data); only the
// tools for that type are offered, then the tool is chosen, and the file
// can come from Drive or from the device.
test("tools are renamed and split by input type", () => {
	assert.equal(en["pdfTools.title"], "Tools");
	assert.equal(cs["pdfTools.title"], "Nástroje");
	assert.equal(en["pdfTools.overviewCard"], "Tools");
	assert.equal(cs["pdfTools.overviewCard"], "Nástroje");
	const page = read("src/components/workspace/pdf-tools.tsx");
	for (const type of ["pdf", "image", "document", "audio", "video", "archive", "data"]) {
		assert.match(page, new RegExp(`id: "${type}", icon:`), type);
		assert.ok(en[`pdfTools.input.${type}`], `en input ${type}`);
		assert.ok(cs[`pdfTools.input.${type}`], `cs input ${type}`);
	}
	// PDF keeps its tools; the other types get convert (image/document also toPdf).
	assert.match(page, /id: "pdf"[^}]*tools: \["merge", "split", "compress", "fromPdf"/);
	assert.match(page, /id: "image"[^}]*tools: \["toPdf", "convert"\]/);
	assert.match(page, /id: "document"[^}]*tools: \["toPdf", "convert"\]/);
	for (const type of ["audio", "video", "archive", "data"]) {
		assert.match(page, new RegExp(`id: "${type}"[^}]*tools: \\["convert"\\]`), type);
	}
	// Wizard steps: input type, then tool, then file & run.
	assert.match(page, /chooseInputType/);
	assert.match(page, /chooseTool/);
	assert.match(page, /pdfTools\.step\.input/);
	assert.match(page, /pdfTools\.step\.tool/);
	assert.match(page, /pdfTools\.step\.file/);
	assert.ok(en["pdfTools.tool.convert"] && cs["pdfTools.tool.convert"]);
});

test("tools accept files from the device and from Drive", () => {
	const page = read("src/components/workspace/pdf-tools.tsx");
	assert.match(page, /pdfTools\.fromDevice/);
	assert.match(page, /pdfTools\.fromDrive/);
	assert.match(page, /\/api\/drive\/items\?/);
	assert.match(page, /view: "recent"/);
	assert.match(page, /\/content\?download=1/);
	assert.match(page, /acceptMatches\(activeInput\.accept/);
	for (const key of ["pdfTools.fromDevice", "pdfTools.fromDrive", "pdfTools.driveSearch", "pdfTools.driveEmpty"]) {
		assert.ok(en[key], `en ${key}`);
		assert.ok(cs[key], `cs ${key}`);
	}
});

test("convert engine lives in core, plugin keeps a shim", () => {
	assert.ok(existsSync("src/lib/convert/drive-convert.ts"));
	assert.match(read("src/lib/convert/drive-convert.ts"), /export function convertTargetsFor/);
	assert.match(read("src/lib/convert/drive-convert.ts"), /export async function convertDriveFile/);
	assert.match(
		read("packages/plugin-app-drive/src/pages/(drive)/drive-convert.ts"),
		/export \* from "@mailflare\/plugin-sdk\/host\/lib\/convert\/drive-convert"/,
	);
	assert.match(read("src/components/workspace/pdf-tools.tsx"), /from "@\/lib\/convert\/drive-convert"/);
});
