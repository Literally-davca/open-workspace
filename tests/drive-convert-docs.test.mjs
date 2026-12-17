import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "ow-drive-convert-docs-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		convert: join(root, "packages/plugin-app-drive/src/pages/(drive)/drive-convert.ts"),
		docs: join(root, "packages/plugin-app-drive/src/pages/(drive)/drive-convert-docs.ts"),
		data: join(root, "packages/plugin-app-drive/src/pages/(drive)/drive-convert-data.ts"),
		converter: join(root, "src/lib/drive/converter.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
	// Host-served FFmpeg asset, loaded lazily in the browser only.
	external: ["/convert/ffmpeg/index.js"],
	alias: { "@": join(root, "src"), "@mailflare/plugin-sdk/host/lib/auth/client": join(root, "src/lib/auth/client.ts") },
});
const convert = await import(pathToFileURL(join(dir, "convert.mjs")).href);
const docs = await import(pathToFileURL(join(dir, "docs.mjs")).href);
const data = await import(pathToFileURL(join(dir, "data.mjs")).href);
const converter = await import(pathToFileURL(join(dir, "converter.mjs")).href);

const MD = "# Title\n\nHello **bold**, *italic* and [link](https://example.com).\n\n- one\n- two\n\n1. first\n2. second\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```\ncode <x>\n```\n\n> quoted\n";

test("document targets are offered locally, pdf via server", () => {
	const exts = (name) => convert.convertTargetsFor(name).map((t) => [t.ext, Boolean(t.server)]);
	assert.deepEqual(exts("a.md"), [["html", false], ["docx", false], ["odt", false], ["rtf", false], ["txt", false], ["epub", false], ["gz", false], ["pdf", true]]);
	assert.deepEqual(exts("a.docx"), [["pdf", true], ["md", false], ["html", false], ["txt", false], ["odt", false], ["rtf", false]]);
	assert.deepEqual(exts("a.doc"), [["pdf", true], ["docx", true], ["odt", true], ["txt", true], ["html", true]]);
	assert.deepEqual(exts("a.pptx"), [["pdf", true], ["odp", true], ["txt", true], ["html", true]]);
	assert.ok(exts("a.csv").some(([ext]) => ext === "xlsx"));
	assert.ok(exts("a.xlsx").some(([ext]) => ext === "csv"));
	assert.ok(exts("a.json").some(([ext]) => ext === "yaml"));
	assert.ok(exts("a.yaml").some(([ext]) => ext === "json"));
	assert.ok(exts("a.tex").some(([ext]) => ext === "docx"));
	assert.ok(exts("a.ipynb").some(([ext]) => ext === "py"));
});

test("markdown -> docx -> markdown round trip keeps structure", async () => {
	const blocks = docs.markdownToBlocks(MD);
	const docx = docs.blocksToDocx(blocks, "Title");
	assert.equal(String.fromCharCode(...docx.slice(0, 2)), "PK");
	const back = docs.blocksToMarkdown(await docs.docxToBlocks(docx));
	assert.match(back, /^# Title/m);
	assert.match(back, /\*\*bold\*\*/);
	assert.match(back, /\[link\]\(https:\/\/example\.com\)/);
	assert.match(back, /- one/);
	assert.match(back, /1\. first/);
	assert.match(back, /\| A \| B \|/);
	assert.match(back, /```\ncode <x>\n```/);
	assert.match(back, /> quoted/);
});

test("markdown -> odt -> markdown round trip, mimetype first", async () => {
	const odt = docs.blocksToOdt(docs.markdownToBlocks(MD), "Title");
	const parts = await docs.readZipTextEntries(odt);
	assert.equal([...parts.keys()][0], "mimetype");
	assert.equal(parts.get("mimetype"), "application/vnd.oasis.opendocument.text");
	const back = docs.blocksToMarkdown(await docs.odtToBlocks(odt));
	assert.match(back, /^# Title/m);
	assert.match(back, /\*\*bold\*\*/);
	assert.match(back, /\[link\]\(https:\/\/example\.com\)/);
	assert.match(back, /\| 1 \| 2 \|/);
});

test("rtf writer/parser round trip incl. unicode, list and hyperlink", () => {
	const blocks = docs.markdownToBlocks("# Nadpis žluťoučký\n\nText **tučný** [odkaz](https://example.com).\n\n- položka\n");
	const rtf = docs.blocksToRtf(blocks);
	assert.match(rtf, /^\{\\rtf1/);
	const back = docs.blocksToMarkdown(docs.rtfToBlocks(rtf));
	assert.match(back, /^# Nadpis žluťoučký/m);
	assert.match(back, /\*\*tučný\*\*/);
	assert.match(back, /\[odkaz\]\(https:\/\/example\.com\)/);
	assert.match(back, /- položka/);
	// Foreign RTF with destinations to skip and \'xx escapes.
	const foreign = "{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\pard Hello \\b world\\b0  \\'e9\\par}";
	assert.match(docs.blocksToText(docs.rtfToBlocks(foreign)), /Hello world é/);
});

test("html -> blocks without DOM; txt/html/docx targets via convertDriveFile", async () => {
	const md = docs.blocksToMarkdown(docs.htmlToBlocks(
		"<h1>H</h1><p>a <strong>b</strong><br>c &amp; d</p><ol><li>x</li><li>y</li></ol><table><tr><th>A</th></tr><tr><td>1</td></tr></table>",
	));
	assert.match(md, /^# H/m);
	assert.match(md, /a \*\*b\*\*/);
	assert.match(md, /1\. x/);
	assert.match(md, /\| A \|/);
	const docxBlob = await convert.convertDriveFile(new Blob([MD]), "a.md", { ext: "docx", mime: "x" });
	assert.equal(String.fromCharCode(...new Uint8Array(await docxBlob.arrayBuffer()).slice(0, 2)), "PK");
	const txt = await (await convert.convertDriveFile(new Blob(["<p>One</p><p>Two</p>"]), "a.html", { ext: "txt", mime: "text/plain" })).text();
	assert.match(txt, /One\n\nTwo/);
});

test("tex/org/rst/wiki/ipynb -> markdown", () => {
	assert.match(docs.texToMarkdown("\\begin{document}\\section{Intro} Hello \\textbf{world}.\\begin{itemize}\\item one\\end{itemize}\\end{document}"),
		/## Intro[\s\S]*\*\*world\*\*[\s\S]*- one/);
	assert.match(docs.orgToMarkdown("* Head\n- item *bold* [[https://example.com][link]]\n"),
		/# Head[\s\S]*- item \*\*bold\*\* \[link\]\(https:\/\/example\.com\)/);
	assert.match(docs.rstToMarkdown("Title\n=====\n\n- item ``code``\n"), /# Title[\s\S]*- item `code`/);
	assert.match(docs.wikiToMarkdown("== Head ==\nSome '''bold''' [[Page|link]]\n* item\n"),
		/## Head[\s\S]*\*\*bold\*\* \[link\]\(Page\)[\s\S]*- item/);
	const notebook = JSON.stringify({ cells: [
		{ cell_type: "markdown", source: ["# Hi\n", "text"] },
		{ cell_type: "code", source: "print(1)" },
	] });
	assert.match(docs.ipynbToMarkdown(notebook), /# Hi[\s\S]*```python\nprint\(1\)\n```/);
	assert.match(docs.ipynbToPython(notebook), /# # Hi[\s\S]*print\(1\)/);
});

test("json <-> yaml/toml/xml/ini", () => {
	const value = { name: "David", age: 30, admin: false, note: null, tags: ["a", "b"], owner: { city: "Praha" } };
	assert.deepEqual(data.parseYaml(data.toYaml(value)), value);
	assert.deepEqual(data.parseToml(data.toToml(value)), { ...value, note: "" }); // TOML has no null
	const xml = data.toXml({ root: { "@_id": 1, item: ["x", 2] } });
	assert.deepEqual(data.parseXmlData(xml), { root: { "@_id": 1, item: ["x", 2] } });
	assert.deepEqual(data.parseIni("[server]\nhost=localhost\nport=8080\n"), { server: { host: "localhost", port: 8080 } });
	assert.match(data.convertDataFormat('{"a":1}', "json", "yaml"), /a: 1/);
	assert.throws(() => data.parseYaml("a: &anchor 1\nb: *anchor\n"), /anchors/);
	assert.deepEqual(data.parseYaml("list:\n  - name: one\n    v: 1\n  - name: two\n    v: 2\n"),
		{ list: [{ name: "one", v: 1 }, { name: "two", v: 2 }] });
	assert.deepEqual(data.parseToml('title = "T"\n[owner]\nname = "D"\n[[items]]\nx = 1\n[[items]]\nx = 2\n'),
		{ title: "T", owner: { name: "D" }, items: [{ x: 1 }, { x: 2 }] });
});

test("csv/tsv <-> xlsx/ods round trip", async () => {
	const rows = [["name", "note", "n"], ["a,b", 'say "hi"', "42"], ["plain", "", "3.5"]];
	assert.deepEqual(await data.xlsxToRows(data.rowsToXlsx(rows)), rows);
	assert.deepEqual(await data.odsToRows(data.rowsToOds(rows)), rows);
	const xlsxBlob = await convert.convertDriveFile(new Blob(["name,n\na,1\n"]), "a.csv", { ext: "xlsx", mime: "x" });
	assert.equal(String.fromCharCode(...new Uint8Array(await xlsxBlob.arrayBuffer()).slice(0, 2)), "PK");
	const csv = await (await convert.convertDriveFile(
		new Blob([data.rowsToXlsx(rows)]), "a.xlsx", { ext: "csv", mime: "text/csv" })).text();
	assert.match(csv, /"a,b","say ""hi""",42/);
});

test("server converter targets: validation, convertTo field, pdf guard", async () => {
	assert.deepEqual(converter.allowedConvertTargets("docx"), ["pdf", "odt", "txt", "html"]);
	assert.deepEqual(converter.allowedConvertTargets("xls"), ["pdf", "xlsx", "ods", "txt", "html"]);
	assert.deepEqual(converter.allowedConvertTargets("ppt"), ["pdf", "pptx", "odp", "txt", "html"]);
	assert.equal(converter.parseConvertTarget(".DOCX"), "docx");
	assert.equal(converter.parseConvertTarget("epub"), null);

	const originalFetch = globalThis.fetch;
	const originalUrl = process.env.GOTENBERG_URL;
	process.env.GOTENBERG_URL = "http://gotenberg.test:3000";
	try {
		let seenForm;
		globalThis.fetch = async (_url, init) => {
			seenForm = init.body;
			return new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { status: 200, headers: { "content-type": "application/octet-stream" } });
		};
		const converted = await converter.convertDocumentWithGotenberg(undefined, {
			filename: "report.doc", content: new ArrayBuffer(4), target: "docx",
		});
		assert.equal(seenForm.get("convertTo"), "docx");
		assert.equal(converted.filename, "report.docx");
		assert.match(converted.contentType, /wordprocessingml/);

		// Gotenberg 8 ignores convertTo and returns PDF: must not misname it.
		globalThis.fetch = async () => new Response("%PDF-1.7 fake", { status: 200, headers: { "content-type": "application/pdf" } });
		await assert.rejects(
			converter.convertDocumentWithGotenberg(undefined, { filename: "report.doc", content: new ArrayBuffer(4), target: "docx" }),
			/returned PDF instead of DOCX/,
		);
		// Default stays PDF and sends no convertTo.
		globalThis.fetch = async (_url, init) => {
			seenForm = init.body;
			return new Response("%PDF-1.7 fake", { status: 200, headers: { "content-type": "application/pdf" } });
		};
		const pdf = await converter.convertDocumentWithGotenberg(undefined, { filename: "report.docx", content: new ArrayBuffer(4) });
		assert.equal(pdf.filename, "report.pdf");
		assert.equal(seenForm.get("convertTo"), null);
		await assert.rejects(
			converter.convertDocumentWithGotenberg(undefined, { filename: "report.docx", content: new ArrayBuffer(4), target: "xlsx" }),
			/Cannot convert/,
		);
	} finally {
		globalThis.fetch = originalFetch;
		if (originalUrl === undefined) delete process.env.GOTENBERG_URL;
		else process.env.GOTENBERG_URL = originalUrl;
	}
});
