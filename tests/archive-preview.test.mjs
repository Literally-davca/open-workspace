import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync, gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const directory = mkdtempSync(join(root, "node_modules", "mailflare-archive-preview-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
await build({
	stdin: {
		contents: `export { listArchive, extractArchiveEntry, ARCHIVE_PREVIEW_LIMITS } from "./src/lib/scanning/archive.ts";`,
		resolveDir: root,
		sourcefile: "archive-preview-test-entry.ts",
	},
	outfile: join(directory, "entry.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	external: ["node:*"],
});
const { listArchive, extractArchiveEntry, ARCHIVE_PREVIEW_LIMITS } = await import(pathToFileURL(join(directory, "entry.mjs")).href);
const enc = (text) => new TextEncoder().encode(text);

/** Minimal ZIP builder: stored or deflated entries, optional flags and lying sizes. */
function makeZip(entries) {
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const entry of entries) {
		const name = enc(entry.name);
		const data = entry.data ?? enc(entry.content ?? "");
		const method = entry.method ?? (entry.deflate ? 8 : 0);
		const compressed = entry.compressed ?? (method === 8 ? new Uint8Array(deflateRawSync(data)) : data);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(6, entry.flags ?? 0, true);
		local.setUint16(8, method, true);
		local.setUint32(18, compressed.length, true);
		local.setUint32(22, entry.declaredSize ?? data.length, true);
		local.setUint16(26, name.length, true);
		locals.push(new Uint8Array(local.buffer), name, compressed);
		const central = new DataView(new ArrayBuffer(46));
		central.setUint32(0, 0x02014b50, true);
		central.setUint16(8, entry.flags ?? 0, true);
		central.setUint16(10, method, true);
		// DOS date/time: 2024-03-05 12:30:00
		central.setUint16(12, (12 << 11) | (30 << 5), true);
		central.setUint16(14, ((2024 - 1980) << 9) | (3 << 5) | 5, true);
		central.setUint32(20, entry.declaredCompressed ?? compressed.length, true);
		central.setUint32(24, entry.declaredSize ?? data.length, true);
		central.setUint16(28, name.length, true);
		central.setUint32(42, offset, true);
		centrals.push(new Uint8Array(central.buffer), name);
		offset += 30 + name.length + compressed.length;
	}
	const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
	const eocd = new DataView(new ArrayBuffer(22));
	eocd.setUint32(0, 0x06054b50, true);
	eocd.setUint16(8, entries.length, true);
	eocd.setUint16(10, entries.length, true);
	eocd.setUint32(12, centralSize, true);
	eocd.setUint32(16, offset, true);
	const parts = [...locals, ...centrals, new Uint8Array(eocd.buffer)];
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) { out.set(part, at); at += part.length; }
	return out;
}

/** Minimal ustar TAR builder. */
function makeTar(entries) {
	const blocks = [];
	for (const entry of entries) {
		const data = entry.data ?? enc(entry.content ?? "");
		const header = new Uint8Array(512);
		const put = (start, text) => header.set(enc(text), start);
		put(0, entry.name);
		put(100, "0000644\0");
		put(124, `${data.length.toString(8).padStart(11, "0")}\0`);
		put(136, `${(entry.mtime ?? 1700000000).toString(8).padStart(11, "0")}\0`);
		header[156] = (entry.type ?? "0").charCodeAt(0);
		put(257, "ustar\0");
		if (entry.prefix) put(345, entry.prefix);
		// checksum
		header.fill(0x20, 148, 156);
		const sum = header.reduce((total, byte) => total + byte, 0);
		put(148, `${sum.toString(8).padStart(6, "0")}\0 `);
		blocks.push(header, data);
		const pad = (512 - (data.length % 512)) % 512;
		if (pad) blocks.push(new Uint8Array(pad));
	}
	blocks.push(new Uint8Array(1024));
	const out = new Uint8Array(blocks.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of blocks) { out.set(part, at); at += part.length; }
	return out;
}

test("zip listing reads the central directory: folders, sizes, dates; entry download inflates", async () => {
	const zip = makeZip([
		{ name: "docs/", content: "" },
		{ name: "docs/readme.txt", content: "hello archive", deflate: true },
		{ name: "photo.bin", content: "x".repeat(2048) },
	]);
	const listing = await listArchive("files.zip", zip);
	assert.equal(listing.ok, true);
	assert.equal(listing.format, "zip");
	assert.equal(listing.totalEntries, 3);
	assert.equal(listing.truncated, false);
	assert.equal(listing.entries[0].isDirectory, true);
	assert.equal(listing.entries[0].downloadable, false);
	assert.equal(listing.entries[1].size, 13);
	assert.equal(listing.entries[1].modifiedAt, "2024-03-05T12:30:00.000Z");
	assert.equal(listing.entries[1].downloadable, true);
	assert.equal(listing.totalSize, 13 + 2048);
	const extracted = await extractArchiveEntry("files.zip", zip, 1);
	assert.equal(extracted.ok, true);
	assert.equal(new TextDecoder().decode(extracted.bytes), "hello archive");
});

test("zip listing is capped and reports truncation", async () => {
	const zip = makeZip(Array.from({ length: ARCHIVE_PREVIEW_LIMITS.maxEntries + 5 }, (_, i) => ({ name: `f${i}.txt`, content: "a" })));
	const listing = await listArchive("many.zip", zip);
	assert.equal(listing.ok, true);
	assert.equal(listing.entries.length, ARCHIVE_PREVIEW_LIMITS.maxEntries);
	assert.equal(listing.totalEntries, ARCHIVE_PREVIEW_LIMITS.maxEntries + 5);
	assert.equal(listing.truncated, true);
});

test("encrypted and zip-bomb-suspect entries are listed but not downloadable", async () => {
	const zip = makeZip([
		{ name: "secret.txt", content: "hidden", flags: 1 },
		{ name: "bomb.bin", content: "small", declaredSize: 5 * 1024 * 1024, declaredCompressed: 100 },
	]);
	const listing = await listArchive("x.zip", zip);
	assert.equal(listing.entries[0].encrypted, true);
	assert.equal(listing.entries[0].downloadable, false);
	assert.deepEqual(await extractArchiveEntry("x.zip", zip, 0), { ok: false, error: "entry_encrypted" });
	assert.deepEqual(await extractArchiveEntry("x.zip", zip, 1), { ok: false, error: "zip_bomb_suspect" });
});

test("tar and tar.gz listing walk headers only, with prefix names and mtime", async () => {
	const tar = makeTar([
		{ name: "dir/", type: "5", content: "" },
		{ name: "file.txt", prefix: "dir/sub", content: "tar content", mtime: 1700000000 },
	]);
	for (const [filename, bytes, format] of [["a.tar", tar, "tar"], ["a.tar.gz", new Uint8Array(gzipSync(tar)), "tar.gz"]]) {
		const listing = await listArchive(filename, bytes);
		assert.equal(listing.ok, true, filename);
		assert.equal(listing.format, format);
		assert.equal(listing.entries[0].isDirectory, true);
		assert.equal(listing.entries[1].name, "dir/sub/file.txt");
		assert.equal(listing.entries[1].modifiedAt, new Date(1700000000 * 1000).toISOString());
		const extracted = await extractArchiveEntry(filename, bytes, 1);
		assert.equal(extracted.ok, true);
		assert.equal(new TextDecoder().decode(extracted.bytes), "tar content");
	}
});

test("oversized archive and oversized entry are refused", async () => {
	const big = new Uint8Array(ARCHIVE_PREVIEW_LIMITS.maxArchiveBytes + 1);
	big.set([0x50, 0x4b]);
	assert.deepEqual(await listArchive("big.zip", big), { ok: false, error: "too_large" });
	const tar = makeTar([{ name: "huge.bin", content: "x", }]);
	// Lie about the size in the header instead of allocating 51 MB of fixture.
	const lying = tar.slice();
	lying.set(enc(`${(ARCHIVE_PREVIEW_LIMITS.maxEntryDownloadBytes + 1).toString(8).padStart(11, "0")}\0`), 124);
	const listing = await listArchive("a.tar", lying);
	assert.equal(listing.entries[0].downloadable, false);
	assert.deepEqual(await extractArchiveEntry("a.tar", lying, 0), { ok: false, error: "entry_too_large" });
});

test("7z and rar report a clear unsupported error, garbage is unsupported_format", async () => {
	assert.deepEqual(await listArchive("a.7z", new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 1])), { ok: false, error: "unsupported_7z" });
	assert.deepEqual(await listArchive("a.rar", enc("Rar!\x1a\x07\x00rest")), { ok: false, error: "unsupported_rar" });
	assert.deepEqual(await listArchive("a.bin", enc("not an archive at all")), { ok: false, error: "unsupported_format" });
	assert.deepEqual(await extractArchiveEntry("a.zip", makeZip([{ name: "f.txt", content: "hi" }]), 9), { ok: false, error: "entry_not_found" });
});
