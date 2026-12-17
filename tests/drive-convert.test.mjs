import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "ow-drive-convert-"));
after(() => rmSync(dir, { recursive: true, force: true }));
await build({
	entryPoints: {
		convert: join(root, "packages/plugin-app-drive/src/pages/(drive)/drive-convert.ts"),
		files: join(root, "src/lib/workspace/files.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
	alias: { "@": join(root, "src"), "@mailflare/plugin-sdk/host/lib/auth/client": join(root, "src/lib/auth/client.ts") },
});
const convert = await import(pathToFileURL(join(dir, "convert.mjs")).href);
const files = await import(pathToFileURL(join(dir, "files.mjs")).href);

test("convert targets cover image, audio, video, office and text", () => {
	assert.deepEqual(convert.convertTargetsFor("a.png", "image/png").map((t) => t.ext), ["jpg", "webp", "svg"]);
	assert.deepEqual(convert.convertTargetsFor("a.svg").map((t) => t.ext), ["png", "jpg", "webp"]);
	assert.deepEqual(convert.convertTargetsFor("a.mp3", "audio/mpeg").map((t) => t.ext), ["wav"]);
	assert.equal(convert.convertTargetsFor("a.mp4")[0].labelKey, "videoPoster");
	assert.deepEqual(convert.convertTargetsFor("a.docx").map((t) => [t.ext, t.server]), [["pdf", true]]);
	assert.ok(convert.convertTargetsFor("a.csv").some((t) => t.ext === "json"));
	assert.deepEqual(convert.convertTargetsFor("a.zip"), []);
	assert.equal(convert.convertedName("my.file.png", "jpg"), "my.file.jpg");
});

test("csv <-> json round trip keeps quoted cells", () => {
	const csv = 'name,note\r\n"a,b","say ""hi"""\r\nplain,\r\n';
	const json = convert.delimitedToJson(csv);
	assert.deepEqual(JSON.parse(json), [
		{ name: "a,b", note: 'say "hi"' },
		{ name: "plain", note: "" },
	]);
	assert.equal(convert.jsonToDelimited(json), csv);
	assert.match(convert.delimitedToMarkdownTable(csv), /\| name \| note \|/);
});

test("markdown and html conversion", () => {
	const html = convert.markdownToHtml("# Title\n\n- **bold** item\n- [link](https://example.com)\n", "T");
	assert.match(html, /<h1>Title<\/h1>/);
	assert.match(html, /<strong>bold<\/strong>/);
	assert.match(html, /href="https:\/\/example\.com"/);
	assert.doesNotMatch(convert.markdownToHtml("<script>alert(1)</script>"), /<script>/);
	assert.match(convert.htmlToText("<p>One</p><p>Two<br>Three</p>"), /One\n+Two\nThree/);
});

test("wav encoder writes a valid PCM16 header and samples", () => {
	const wav = convert.encodeWav([new Float32Array([0, 0.5, -1]), new Float32Array([0, -0.5, 1])], 8000);
	const view = new DataView(wav);
	assert.equal(String.fromCharCode(...new Uint8Array(wav, 0, 4)), "RIFF");
	assert.equal(view.getUint16(22, true), 2);
	assert.equal(view.getUint32(24, true), 8000);
	assert.equal(view.getUint32(40, true), 3 * 2 * 2);
	assert.equal(view.getInt16(44 + 4, true), Math.trunc(0.5 * 0x7fff));
	assert.equal(view.getInt16(44 + 8, true), -0x8000);
});

test("slide shape rotation is sanitized and exported to pptx", () => {
	const slides = files.sanitizeSlides([{
		id: "s1", title: "T", body: "", notes: "", bg: "dark",
		shapes: [{ id: "a", kind: "rect", color: "#ff0000", x: 1, y: 2, w: 3, h: 4, rotation: 375 }],
	}]);
	assert.equal(slides[0].shapes[0].rotation, 15);
	const pptx = new TextDecoder("latin1").decode(files.createPptxFromSlides(slides, "Deck"));
	assert.match(pptx, /rot="900000"/);
});
