import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "open-workspace-open-metadata-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
const outfile = join(outDir, "open-metadata.mjs");

await build({
	stdin: {
		contents: `export * from "./src/lib/workspace/files.ts";`,
		resolveDir: root,
		sourcefile: "open-metadata-test-entry.ts",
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
	NATIVE_METADATA_MAX_BYTES,
	createPptxFromSlides,
	embedNativeFileMetadata,
	embedNativeMetadata,
	extractSlidesFromPptx,
	nativeMetadataInstance,
	nativeMetadataKind,
	stripNativeFileMetadata,
	stripNativeMetadata,
} = await import(pathToFileURL(outfile).href);

const enc = new TextEncoder();
const dec = new TextDecoder();
const META = { instance: "https://workspace.example.eu", fileId: "drv_abc123" };

/** Stored ZIP entries as [name, text] pairs, like the desktop parser scans them. */
function storedEntries(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const entries = [];
	let offset = 0;
	while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
		const method = view.getUint16(offset + 8, true);
		const size = view.getUint32(offset + 18, true);
		const nameLen = view.getUint16(offset + 26, true);
		const extraLen = view.getUint16(offset + 28, true);
		const nameStart = offset + 30;
		const dataStart = nameStart + nameLen + extraLen;
		entries.push([
			dec.decode(bytes.subarray(nameStart, nameStart + nameLen)),
			method,
			dec.decode(bytes.subarray(dataStart, dataStart + size)),
		]);
		offset = dataStart + size;
	}
	return entries;
}

test("instance resolution mirrors getPublicOrigin", () => {
	const req = (headers, url = "https://internal:3000/api/drive") => ({
		url,
		headers: { get: (name) => headers[name] ?? null },
	});
	assert.equal(nativeMetadataInstance("https://ws.example.eu/", req({})), "https://ws.example.eu");
	assert.equal(
		nativeMetadataInstance("", req({ "x-forwarded-proto": "https", "x-forwarded-host": "ws.example.eu, proxy" })),
		"https://ws.example.eu",
	);
	assert.equal(nativeMetadataInstance(null, req({ host: "ws.example.eu" })), "https://ws.example.eu");
	assert.equal(nativeMetadataInstance(undefined, req({ host: "0.0.0.0:3000" })), "https://internal:3000");
});

test("metadata kind covers legacy names but not .pptx", () => {
	assert.equal(nativeMetadataKind("a.opendocs", ""), "doc");
	assert.equal(nativeMetadataKind("a.epdoc", ""), "doc");
	assert.equal(nativeMetadataKind("a.epsheet", ""), "sheet");
	assert.equal(nativeMetadataKind("a.epslides", ""), "slide");
	assert.equal(nativeMetadataKind("a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), null);
	assert.equal(nativeMetadataKind("a.txt", "text/plain"), null);
});

test("docs: meta tags are prepended, foreign ones replaced, embedding is idempotent", () => {
	const foreign = `<meta name="openworkspace:instance" content="https://evil.example">\n` +
		`<meta content="drv_evil" name="openworkspace:file-id">\n<p>Hello</p>`;
	const embedded = dec.decode(embedNativeMetadata("doc", enc.encode(foreign), META));
	assert.ok(embedded.startsWith(
		`<meta name="openworkspace:instance" content="https://workspace.example.eu">\n` +
		`<meta name="openworkspace:file-id" content="drv_abc123">\n` +
		`<meta name="openworkspace:url" content="https://workspace.example.eu/docs/drv_abc123">\n`,
	));
	assert.ok(embedded.endsWith("<p>Hello</p>"));
	assert.ok(!embedded.includes("evil.example"));
	assert.ok(!embedded.includes("drv_evil"));
	// Our deep link comes before any editor URL in the content, so the
	// desktop parser cannot mistake a linked document for this file.
	const linked = dec.decode(embedNativeMetadata("doc", enc.encode(`<p><a href="https://other.example/docs/drv_other">x</a></p>`), META));
	assert.ok(linked.indexOf("openworkspace:url") < linked.indexOf("other.example"));
	// Idempotent and strippable back to the original fragment.
	assert.equal(dec.decode(embedNativeMetadata("doc", enc.encode(embedded), META)), embedded);
	assert.equal(dec.decode(stripNativeMetadata("doc", enc.encode(embedded))), "<p>Hello</p>");
});

test("sheets: openWorkspace object is the first key, foreign metadata replaced", () => {
	const workbook = JSON.stringify({ id: "ep-workbook", name: "Rozpočet", sheets: {} });
	const embedded = dec.decode(embedNativeMetadata("sheet", enc.encode(workbook), META));
	const parsed = JSON.parse(embedded);
	assert.deepEqual(parsed.openWorkspace, {
		instance: "https://workspace.example.eu",
		fileId: "drv_abc123",
		url: "https://workspace.example.eu/sheets/drv_abc123",
	});
	assert.ok(embedded.startsWith(`{"openWorkspace":`));
	assert.equal(parsed.name, "Rozpočet");
	assert.equal(dec.decode(embedNativeMetadata("sheet", enc.encode(embedded), META)), embedded);
	assert.equal(dec.decode(stripNativeMetadata("sheet", enc.encode(embedded))), workbook);

	const foreign = JSON.stringify({
		openWorkspace: { instance: "https://evil.example", fileId: "drv_evil", accountEmail: "a@evil.example" },
		fileId: "drv_evil2",
		id: "ep-workbook",
		sheets: {},
	});
	const replaced = JSON.parse(dec.decode(embedNativeMetadata("sheet", enc.encode(foreign), META)));
	assert.equal(replaced.openWorkspace.instance, "https://workspace.example.eu");
	assert.equal(replaced.openWorkspace.fileId, "drv_abc123");
	assert.ok(!("accountEmail" in replaced.openWorkspace));
	assert.ok(!("fileId" in replaced));

	// Pretty-printed workbooks keep their formatting when metadata is added.
	const pretty = `{\n  "id": "ep-workbook",\n  "sheets": {}\n}`;
	const prettyEmbedded = dec.decode(embedNativeMetadata("sheet", enc.encode(pretty), META));
	assert.ok(prettyEmbedded.includes(`\n  "id": "ep-workbook"`));
	assert.equal(JSON.parse(prettyEmbedded).openWorkspace.fileId, "drv_abc123");
});

test("sheets: unparseable content cannot spoof another instance", () => {
	const crafted = `not json {"openWorkspace":{"instance":"https://evil.example","fileId":"drv_evil"}}`;
	const embedded = dec.decode(embedNativeMetadata("sheet", enc.encode(crafted), META));
	assert.ok(!embedded.includes("openWorkspace"));
	assert.ok(!embedded.includes(`"fileId"`));
});

test("slides: stored docProps/openworkspace.json entry comes first", () => {
	const deck = createPptxFromSlides([{ id: "s1", title: "Pitch", body: "Body", notes: "", bg: "dark" }], "Pitch");
	const embedded = embedNativeMetadata("slide", deck, META);
	const entries = storedEntries(embedded);
	assert.equal(entries[0][0], "docProps/openworkspace.json");
	assert.equal(entries[0][1], 0, "metadata entry is stored uncompressed");
	assert.deepEqual(JSON.parse(entries[0][2]), {
		openWorkspace: {
			instance: "https://workspace.example.eu",
			fileId: "drv_abc123",
			url: "https://workspace.example.eu/slides/drv_abc123",
		},
	});
	// The deck still round-trips through the slides reader.
	assert.equal(extractSlidesFromPptx(embedded, "Pitch")[0].title, "Pitch");
	// Idempotent; stripping removes the entry and keeps the deck readable.
	assert.deepEqual(embedNativeMetadata("slide", embedded, META), embedded);
	const stripped = stripNativeMetadata("slide", embedded);
	assert.ok(!storedEntries(stripped).some(([name]) => name.includes("openworkspace")));
	assert.equal(extractSlidesFromPptx(stripped, "Pitch")[0].title, "Pitch");
});

test("slides: foreign metadata entries and sidecar keys are replaced", () => {
	const deck = createPptxFromSlides([{ id: "s1", title: "Pitch", body: "", notes: "", bg: "dark" }], "Pitch");
	const foreign = embedNativeMetadata("slide", deck, { instance: "https://evil.example", fileId: "drv_evil" });
	const replaced = embedNativeMetadata("slide", foreign, META);
	const text = dec.decode(replaced);
	assert.ok(!text.includes("evil.example"));
	assert.ok(!text.includes("drv_evil"));
	assert.equal(storedEntries(replaced).filter(([name]) => name === "docProps/openworkspace.json").length, 1);
});

test("slides: non-ZIP content cannot spoof another instance", () => {
	const crafted = enc.encode(`{"openWorkspace":{"instance":"https://evil.example","fileId":"drv_evil"}}`);
	const embedded = dec.decode(embedNativeMetadata("slide", crafted, META));
	assert.ok(!embedded.toLowerCase().includes("openworkspace"));
	assert.ok(!embedded.includes(`"fileId"`));
	assert.equal(embedded.length, crafted.length, "neutralisation keeps byte offsets");
});

test("file-level helper respects kind, size cap and metadata validity", () => {
	const doc = enc.encode("<p>x</p>");
	assert.ok(dec.decode(embedNativeFileMetadata("a.opendocs", "", doc, META)).includes("openworkspace:instance"));
	assert.equal(embedNativeFileMetadata("a.txt", "text/plain", doc, META), doc);
	const big = new Uint8Array(NATIVE_METADATA_MAX_BYTES + 1);
	assert.equal(embedNativeFileMetadata("a.opendocs", "", big, META), big);
	assert.equal(embedNativeFileMetadata("a.opendocs", "", doc, { instance: "not a url", fileId: "drv_1" }), doc);
	assert.equal(embedNativeFileMetadata("a.opendocs", "", doc, { instance: "https://ws.example.eu", fileId: "../etc" }), doc);
	assert.equal(
		dec.decode(stripNativeFileMetadata("a.opendocs", "", embedNativeFileMetadata("a.opendocs", "", doc, META))),
		"<p>x</p>",
	);
	assert.ok(existsSync(outfile));
});
