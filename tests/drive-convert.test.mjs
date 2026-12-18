import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
		headers: join(root, "src/lib/security/headers.ts"),
	},
	outdir: dir, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", logLevel: "silent",
	// The FFmpeg engine is a host-served static asset loaded lazily in the
	// browser only; never bundle it (Turbopack cannot resolve its worker).
	external: ["/convert/ffmpeg/index.js"],
	alias: { "@": join(root, "src"), "@mailflare/plugin-sdk/host/lib/auth/client": join(root, "src/lib/auth/client.ts") },
});
const convert = await import(pathToFileURL(join(dir, "convert.mjs")).href);
const files = await import(pathToFileURL(join(dir, "files.mjs")).href);
const headers = await import(pathToFileURL(join(dir, "headers.mjs")).href);

test("convert targets cover image, audio, video, office and text", () => {
	assert.deepEqual(convert.convertTargetsFor("a.mp3", "audio/mpeg").map((t) => t.ext), ["m4a", "ogg", "opus", "flac", "aac", "wav"]);
	assert.equal(convert.convertTargetsFor("a.mp4").find((t) => t.ext === "png").labelKey, "videoPoster");
	assert.deepEqual(convert.convertTargetsFor("a.png", "image/png").map((t) => t.ext),
		["jpg", "webp", "avif", "bmp", "gif", "ico", "ppm", "pgm", "pbm", "tga", "svg"]);
	assert.deepEqual(convert.convertTargetsFor("a.svg").map((t) => t.ext),
		["png", "jpg", "webp", "avif", "bmp", "gif", "ico", "ppm", "pgm", "pbm", "tga"]);
	assert.ok(convert.convertTargetsFor("photo.heic").some((t) => t.ext === "jpg"));
	assert.ok(convert.convertTargetsFor("scan.tiff").some((t) => t.ext === "png"));
	assert.equal(convert.convertTargetsFor("a.mp4").find((t) => t.ext === "mp3").labelKey, "audioExtract");
	assert.deepEqual(convert.convertTargetsFor("a.docx").map((t) => [t.ext, Boolean(t.server)]),
		[["pdf", true], ["md", false], ["html", false], ["txt", false], ["odt", false], ["rtf", false]]);
	assert.ok(convert.convertTargetsFor("a.csv").some((t) => t.ext === "json"));
	assert.deepEqual(convert.convertTargetsFor("a.zip").map((t) => t.ext), ["tar", "tar.gz", "txt", "json"]);
	assert.deepEqual(convert.convertTargetsFor("a.tar.gz").map((t) => t.ext), ["zip", "tar", "txt", "json"]);
	assert.deepEqual(convert.convertTargetsFor("a.tar").map((t) => t.ext), ["zip", "tar.gz", "txt", "json"]);
	assert.equal(convert.convertTargetsFor("notes.txt.gz")[0].ext, "txt");
	assert.equal(convert.convertedName("a.tar.gz", "zip"), "a.zip");
	assert.equal(convert.convertedName("a.zip", "tar.gz"), "a.tar.gz");
	assert.deepEqual(convert.convertTargetsFor("font.ttf").map((t) => t.ext), ["woff"]);
	assert.deepEqual(convert.convertTargetsFor("font.woff").map((t) => t.ext), ["ttf"]);
	assert.deepEqual(convert.convertTargetsFor("font.woff2"), []); // brotli/glyf: not offered, see drive-convert-font.ts
	assert.deepEqual(convert.convertTargetsFor("book.epub").map((t) => t.ext), ["txt", "html", "md"]);
	assert.ok(convert.convertTargetsFor("book.fb2").some((t) => t.ext === "epub"));
	assert.ok(convert.convertTargetsFor("notes.md").some((t) => t.ext === "epub"));
	assert.ok(convert.convertTargetsFor("notes.txt").some((t) => t.ext === "gz"));
	assert.equal(convert.convertedName("my.file.png", "jpg"), "my.file.jpg");
	// Native .open* files get a Convert menu too (they previously had none).
	assert.deepEqual(convert.convertTargetsFor("Doc.opendocs", "application/vnd.open-workspace.docs+html").map((t) => t.ext),
		["docx", "odt", "rtf", "md", "html", "txt", "epub", "pdf"]);
	assert.deepEqual(convert.convertTargetsFor("Deck.openslides").map((t) => t.ext), ["pdf", "pptx", "odp", "txt", "html"]);
	assert.deepEqual(convert.convertTargetsFor("Sheet.opensheets").map((t) => t.ext), ["xlsx"]);
	assert.ok(convert.isConvertible("Legacy.epdoc"));
});

test("native .opendocs converts locally like html", async () => {
	const target = convert.convertTargetsFor("Doc.opendocs").find((t) => t.ext === "md");
	const out = await convert.convertDriveFile(new Blob(["<h1>Hi</h1><p>Body</p>"], { type: "application/vnd.open-workspace.docs+html" }), "Doc.opendocs", target);
	assert.match(await out.text(), /Hi/);
	assert.match(await out.text(), /Body/);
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

test("ffmpeg targets cover audio, video and the extended input formats", () => {
	const audio = ["mp3", "m4a", "ogg", "opus", "flac", "aac", "wav"];
	assert.deepEqual(convert.convertTargetsFor("a.wma").map((t) => t.ext), audio);
	assert.deepEqual(convert.convertTargetsFor("a.aiff").map((t) => t.ext), audio);
	assert.deepEqual(convert.convertTargetsFor("a.amr").map((t) => t.ext), audio);
	// Same-format is excluded, except WAV -> WAV (resample / mono).
	assert.deepEqual(convert.convertTargetsFor("a.wav").map((t) => t.ext), audio);
	assert.equal(convert.convertTargetsFor("a.wav").find((t) => t.ext === "wav").labelKey, "wavResample");
	assert.ok(convert.convertTargetsFor("a.mp3").every((t) => t.ffmpeg));
	// No MIDI synth in FFmpeg, so .mid stays unconvertible.
	assert.deepEqual(convert.convertTargetsFor("a.mid"), []);

	const video = ["mp4", "webm", "mkv", "mov", "gif", "mp3", "wav", "png", "jpg"];
	for (const ext of ["flv", "wmv", "mpg", "mpeg", "ts", "3gp", "ogv", "avi"]) {
		assert.deepEqual(convert.convertTargetsFor(`a.${ext}`).map((t) => t.ext), video, ext);
	}
	assert.deepEqual(convert.convertTargetsFor("a.mp4").map((t) => t.ext), video.filter((ext) => ext !== "mp4"));
	assert.equal(convert.convertTargetsFor("a.mkv").find((t) => t.ext === "mp3").labelKey, "audioExtract");
	assert.equal(convert.convertTargetsFor("a.mkv").find((t) => t.ext === "gif").labelKey, "gifShort");
	// An audio-only WebM (by content type) gets audio targets, not video ones.
	assert.deepEqual(convert.convertTargetsFor("a.webm", "audio/webm").map((t) => t.ext), audio);
	assert.equal(convert.FFMPEG_MAX_INPUT_BYTES, 200 * 1024 * 1024);
});

test("ffmpeg args builder picks codecs and honours audio options", () => {
	assert.deepEqual(convert.ffmpegArgsFor("song.wma", "mp3"), [
		"-hide_banner", "-nostdin", "-y", "-i", "input.wma", "-vn", "-c:a", "libmp3lame", "-q:a", "2", "output.mp3",
	]);
	assert.ok(convert.ffmpegArgsFor("a.wav", "ogg").includes("libvorbis"));
	assert.ok(convert.ffmpegArgsFor("a.wav", "flac").includes("flac"));
	const m4a = convert.ffmpegArgsFor("a.flac", "m4a", { mono: true, sampleRate: 22050 });
	assert.deepEqual(m4a.slice(-5), ["-ac", "1", "-ar", "22050", "output.m4a"]);
	assert.ok(m4a.includes("+faststart") && m4a.includes("-ac") && m4a.includes("22050"));
	// libopus rejects 44.1 kHz; the builder substitutes 48 kHz.
	const opus = convert.ffmpegArgsFor("a.wav", "opus", { sampleRate: 44100 });
	assert.equal(opus[opus.indexOf("-ar") + 1], "48000");
	assert.equal(convert.ffmpegArgsFor("a.wav", "opus", { sampleRate: 16000 }).at(-2), "16000");

	const mp4 = convert.ffmpegArgsFor("clip.wmv", "mp4");
	assert.ok(mp4.includes("libx264") && mp4.includes("0:a:0?") && mp4.at(-1) === "output.mp4");
	assert.ok(convert.ffmpegArgsFor("clip.mp4", "webm").includes("libvpx"));
	assert.ok(convert.ffmpegArgsFor("clip.mp4", "mkv").includes("libx264"));
	assert.ok(convert.ffmpegArgsFor("clip.flv", "mov").includes("+faststart"));
	// Audio extraction from video is just an audio target.
	assert.ok(convert.ffmpegArgsFor("clip.mkv", "wav").includes("-vn"));

	const gif = convert.ffmpegArgsFor("clip.mp4", "gif");
	assert.equal(gif[gif.indexOf("-t") + 1], String(convert.FFMPEG_GIF_MAX_SECONDS));
	assert.match(gif[gif.indexOf("-vf") + 1], /palettegen/);
	assert.throws(() => convert.ffmpegArgsFor("a.mp4", "png"), /Unsupported/);
});

test("drive convert CSP allows the FFmpeg worker and WASM, main policy does not", () => {
	const csp = (list) => list.find((h) => h.key === "Content-Security-Policy").value;
	const convert = csp(headers.getDriveConvertHeaders());
	assert.match(convert, /worker-src 'self' blob:/);
	assert.match(convert, /'wasm-unsafe-eval'/);
	assert.equal(headers.DRIVE_PATH, "/drive");
	assert.equal(headers.CONVERT_ASSET_PREFIX, "/convert");
	const main = csp(headers.getSecurityHeaders());
	assert.doesNotMatch(main, /wasm-unsafe-eval/);
	assert.doesNotMatch(main, /worker-src/);
});

test("ffmpeg class loads as a static asset, never through the bundler", () => {
	// @ffmpeg/ffmpeg constructs its worker from a runtime URL; Turbopack
	// cannot resolve that and the production build fails (patch21 CI).
	// The class therefore ships in public/convert/ffmpeg/ and is imported
	// with turbopackIgnore. Guard both halves of that arrangement.
	const source = readFileSync(join(root, "packages/plugin-app-drive/src/pages/(drive)/drive-convert.ts"), "utf8");
	assert.doesNotMatch(source, /(?<!typeof )import\(\s*"@ffmpeg\/ffmpeg"\s*\)/);
	assert.match(source, /import\(\/\* turbopackIgnore: true \*\/ "\/convert\/ffmpeg\/index\.js"\)/);
	const copyScript = readFileSync(join(root, "scripts/copy-ffmpeg-assets.mjs"), "utf8");
	for (const asset of ["index.js", "classes.js", "utils.js", "types.js", "worker.js", "const.js", "errors.js", "ffmpeg-core.js", "ffmpeg-core.wasm"]) {
		assert.ok(copyScript.includes(`"${asset}"`), `copy-ffmpeg-assets copies ${asset}`);
	}
});

/* ------------------------------------------------- patch21 format codecs -- */

const sampleImage = () => ({
	width: 3,
	height: 2,
	data: new Uint8ClampedArray([
		255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128,
		0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 0,
	]),
});

test("bmp round trip preserves pixels and alpha", () => {
	const image = sampleImage();
	const bmp = convert.encodeBmp(image);
	assert.equal(String.fromCharCode(bmp[0], bmp[1]), "BM");
	const back = convert.decodeBmp(bmp);
	assert.equal(back.width, 3);
	assert.deepEqual([...back.data], [...image.data]);
});

test("ico wraps a PNG payload with 256-as-zero dimensions", () => {
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
	const ico = convert.encodeIco(png, 256, 16);
	const view = new DataView(ico.buffer);
	assert.equal(view.getUint16(2, true), 1);
	assert.equal(ico[6], 0); // 256 encoded as 0
	assert.equal(ico[7], 16);
	assert.equal(view.getUint32(14, true), png.length);
	assert.deepEqual([...ico.subarray(22)], [...png]);
	assert.throws(() => convert.encodeIco(png, 257, 16), /256/);
});

test("gif encoder emits a GIF89a with palette and transparency", () => {
	const gif = convert.encodeGif(sampleImage());
	assert.equal(new TextDecoder().decode(gif.subarray(0, 6)), "GIF89a");
	assert.equal(gif[gif.length - 1], 0x3b);
	// Graphic Control Extension marks the transparent index.
	assert.ok([...gif].some((byte, i) => byte === 0x21 && gif[i + 1] === 0xf9));
	// A larger noisy image exercises LZW dictionary growth past 9 bits.
	const noisy = { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4) };
	let seed = 42;
	for (let i = 0; i < noisy.data.length; i += 4) {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		noisy.data[i] = seed % 256; noisy.data[i + 1] = (seed >> 8) % 256; noisy.data[i + 2] = (seed >> 16) % 256; noisy.data[i + 3] = 255;
	}
	const big = convert.encodeGif(noisy);
	assert.equal(new TextDecoder().decode(big.subarray(0, 6)), "GIF89a");
	assert.ok(big.length > 1000);
});

test("netpbm ppm/pgm/pbm round trips", () => {
	const image = sampleImage();
	const ppm = convert.decodeNetpbm(convert.encodePpm(image));
	assert.deepEqual([...ppm.data.subarray(0, 8)], [255, 0, 0, 255, 0, 255, 0, 255]);
	// Alpha composites over white: 50% blue -> light blue.
	assert.ok(ppm.data[10] > 200 && ppm.data[8] > 100);
	const pgm = convert.decodeNetpbm(convert.encodePgm(image));
	assert.equal(pgm.data[0], Math.round(0.299 * 255));
	assert.equal(pgm.data[0], pgm.data[1]);
	const pbm = convert.decodeNetpbm(convert.encodePbm(image));
	assert.equal(pbm.data[0], 0); // red luminance 0.299*255=76 < 128, so black
	assert.equal(pbm.data[16], 255); // white pixel stays white (row 2, x=1)
	// ASCII variants and comments.
	const ascii = convert.decodeNetpbm(new TextEncoder().encode("P3\n# comment\n2 1\n100\n100 0 0 0 50 100\n"));
	assert.deepEqual([...ascii.data], [255, 0, 0, 255, 0, 128, 255, 255]);
	const asciiBitmap = convert.decodeNetpbm(new TextEncoder().encode("P1\n2 1\n1 0\n"));
	assert.deepEqual([...asciiBitmap.data], [0, 0, 0, 255, 255, 255, 255, 255]);
});

test("tga round trip with alpha and RLE decoding", () => {
	const image = sampleImage();
	const back = convert.decodeTga(convert.encodeTga(image));
	assert.deepEqual([...back.data], [...image.data]);
	// Hand-built RLE truecolour 2x1: run packet of 2 red pixels, bottom origin.
	const rle = new Uint8Array(18 + 1 + 3);
	rle[2] = 10; rle[12] = 2; rle[14] = 1; rle[16] = 24;
	rle[18] = 0x81; rle[19] = 0; rle[20] = 0; rle[21] = 255; // BGR red
	const decoded = convert.decodeTga(rle);
	assert.deepEqual([...decoded.data], [255, 0, 0, 255, 255, 0, 0, 255]);
});

test("tiff decoder reads uncompressed, packbits and palette strips", async () => {
	// Minimal little-endian TIFF builder for tests.
	const buildTiff = ({ width, height, bits, samples, photometric, compression = 1, strip, colorMap }) => {
		const entries = [
			[256, 4, 1, width], [257, 4, 1, height], [258, 3, samples, bits], [259, 3, 1, compression],
			[262, 3, 1, photometric], [273, 4, 1, 0], [277, 3, 1, samples], [278, 4, 1, height],
			[279, 4, 1, strip.length], ...(colorMap ? [[320, 3, colorMap.length, 0]] : []),
		].sort((a, b) => a[0] - b[0]);
		const headerSize = 8 + 2 + entries.length * 12 + 4;
		const bitsArray = samples > 1 ? samples * 2 : 0;
		const colorMapBytes = colorMap ? colorMap.length * 2 : 0;
		const stripOffset = headerSize + bitsArray + colorMapBytes;
		const out = new Uint8Array(stripOffset + strip.length);
		const view = new DataView(out.buffer);
		out[0] = 0x49; out[1] = 0x49; view.setUint16(2, 42, true); view.setUint32(4, 8, true);
		view.setUint16(8, entries.length, true);
		let extra = headerSize;
		entries.forEach(([tag, type, count, value], i) => {
			const at = 10 + i * 12;
			view.setUint16(at, tag, true); view.setUint16(at + 2, type, true); view.setUint32(at + 4, count, true);
			if (tag === 273) view.setUint32(at + 8, stripOffset, true);
			else if (tag === 258 && samples > 1) {
				view.setUint32(at + 8, extra, true);
				for (let sIdx = 0; sIdx < samples; sIdx += 1) view.setUint16(extra + sIdx * 2, bits, true);
				extra += bitsArray;
			} else if (tag === 320) {
				view.setUint32(at + 8, extra, true);
				colorMap.forEach((v, idx) => view.setUint16(extra + idx * 2, v, true));
				extra += colorMapBytes;
			} else if (type === 3) view.setUint16(at + 8, value, true);
			else view.setUint32(at + 8, value, true);
		});
		out.set(strip, stripOffset);
		return out;
	};
	const rgb = await convert.decodeTiff(buildTiff({
		width: 2, height: 1, bits: 8, samples: 3, photometric: 2,
		strip: new Uint8Array([255, 0, 0, 0, 0, 255]),
	}));
	assert.deepEqual([...rgb.data], [255, 0, 0, 255, 0, 0, 255, 255]);
	const grey16 = await convert.decodeTiff(buildTiff({
		width: 2, height: 1, bits: 16, samples: 1, photometric: 1,
		strip: new Uint8Array([0xff, 0xff, 0x00, 0x80]),
	}));
	assert.equal(grey16.data[0], 255);
	assert.equal(grey16.data[4], 128);
	// PackBits: repeat header 0xFE = repeat next byte 3 times.
	const packed = await convert.decodeTiff(buildTiff({
		width: 3, height: 1, bits: 8, samples: 1, photometric: 0, compression: 32773,
		strip: new Uint8Array([0xfe, 0]),
	}));
	assert.deepEqual([packed.data[0], packed.data[4], packed.data[8]], [255, 255, 255]); // WhiteIsZero
	const palette = await convert.decodeTiff(buildTiff({
		width: 2, height: 1, bits: 8, samples: 1, photometric: 3,
		strip: new Uint8Array([0, 1]),
		colorMap: [65535, 0, 0, 65535, 0, 0], // red, green (R plane, G plane, B plane)
	}));
	assert.deepEqual([...palette.data], [255, 0, 0, 255, 0, 255, 0, 255]);
	// 1-bit rows pad to whole bytes (width 10 -> 2 bytes per row).
	const oneBit = await convert.decodeTiff(buildTiff({
		width: 10, height: 2, bits: 1, samples: 1, photometric: 1,
		strip: new Uint8Array([0xaa, 0x80, 0x00, 0x00]),
	}));
	assert.deepEqual([oneBit.data[0], oneBit.data[4], oneBit.data[32], oneBit.data[40]], [255, 0, 255, 0]);
	await assert.rejects(convert.decodeTiff(new Uint8Array([0x49, 0x49, 43, 0, 8, 0, 0, 0])), /BigTIFF/);
});

const archiveEntries = () => ([
	{ name: "docs/", data: new Uint8Array(0), directory: true, mtime: 1700000000 },
	{ name: "docs/readme.txt", data: new TextEncoder().encode("hello ".repeat(100)), directory: false, mtime: 1700000000 },
	{ name: "bin.dat", data: new Uint8Array([0, 1, 2, 250, 251, 252]), directory: false, mtime: 1700000000 },
]);

test("zip round trip with deflate, crc and listing", async () => {
	const entries = archiveEntries();
	const zip = await convert.writeZip(entries);
	assert.equal(new DataView(zip.buffer).getUint32(0, true), 0x04034b50);
	const back = await convert.readZip(zip);
	assert.deepEqual(back.map((e) => e.name), entries.map((e) => e.name));
	assert.deepEqual([...back[1].data], [...entries[1].data]);
	assert.deepEqual([...back[2].data], [...entries[2].data]);
	assert.match(convert.archiveListingText(back), /docs\/readme\.txt/);
	assert.equal(JSON.parse(convert.archiveListingJson(back))[1].size, 600);
	// Corruption is caught by CRC.
	const broken = zip.slice();
	broken[85] ^= 0xff; // inside the deflated readme payload
	await assert.rejects(convert.readZip(broken), /corrupt|CRC|size/);
});

test("tar round trip incl. long names, and zip<->tar via convertDriveFile", async () => {
	const longName = `${"a".repeat(60)}/${"b".repeat(60)}.txt`;
	const entries = [...archiveEntries(), { name: longName, data: new TextEncoder().encode("long"), directory: false, mtime: 1700000000 }];
	const tar = convert.writeTar(entries);
	const back = convert.readTar(tar);
	assert.deepEqual(back.map((e) => e.name), entries.map((e) => e.name));
	assert.equal(new TextDecoder().decode(back[3].data), "long");
	const zipBlob = await convert.convertDriveFile(new Blob([tar]), "a.tar", { ext: "zip", mime: "application/zip" });
	const rezipped = await convert.readZip(new Uint8Array(await zipBlob.arrayBuffer()));
	assert.deepEqual(rezipped.map((e) => e.name), entries.map((e) => e.name));
	const tarGz = await convert.convertDriveFile(zipBlob, "a.zip", { ext: "tar.gz", mime: "application/gzip" });
	const untarred = convert.readTar(await convert.gunzipBytes(new Uint8Array(await tarGz.arrayBuffer())));
	assert.deepEqual(untarred.map((e) => e.name), entries.map((e) => e.name));
	const listing = await convert.convertDriveFile(zipBlob, "a.zip", { ext: "txt", mime: "text/plain", labelKey: "archiveList" });
	assert.match(await listing.text(), /readme\.txt/);
});

test("archive path traversal is refused on read and write", async () => {
	assert.equal(convert.sanitizeArchivePath("../evil.txt"), null);
	assert.equal(convert.sanitizeArchivePath("/etc/passwd"), null);
	assert.equal(convert.sanitizeArchivePath("C:\\evil.txt"), null);
	assert.equal(convert.sanitizeArchivePath("a/./b.txt"), "a/b.txt");
	assert.equal(convert.sanitizeArchivePath("a\\b.txt"), "a/b.txt");
	await assert.rejects(
		convert.writeZip([{ name: "../evil.txt", data: new Uint8Array(1), directory: false }]),
		/unsafe path/,
	);
	// A tar whose header carries a traversal name (checksum fixed up by hand).
	const tar = convert.writeTar([{ name: "ok.txt", data: new Uint8Array([65]), directory: false }]);
	const evil = tar.slice();
	evil.set(new TextEncoder().encode("../evil.txt"), 0);
	evil.fill(0x20, 148, 156);
	let checksum = 0;
	for (let i = 0; i < 512; i += 1) checksum += evil[i];
	evil.set(new TextEncoder().encode(checksum.toString(8).padStart(6, "0")), 148);
	evil[154] = 0; evil[155] = 0x20;
	assert.throws(() => convert.readTar(evil), /unsafe path/);
	// The "./" root entry GNU tar emits is skipped, not refused.
	const rooted = convert.writeTar([
		{ name: "docs/", data: new Uint8Array(0), directory: true },
		{ name: "docs/a.txt", data: new Uint8Array([65]), directory: false },
	]);
	rooted.fill(0, 0, 100);
	rooted.set(new TextEncoder().encode("./"), 0);
	rooted.fill(0x20, 148, 156);
	let rootChecksum = 0;
	for (let i = 0; i < 512; i += 1) rootChecksum += rooted[i];
	rooted.set(new TextEncoder().encode(rootChecksum.toString(8).padStart(6, "0")), 148);
	rooted[154] = 0; rooted[155] = 0x20;
	assert.deepEqual(convert.readTar(rooted).map((e) => e.name), ["docs/a.txt"]);
});

test("gzip single file round trip via convertDriveFile", async () => {
	const gz = await convert.convertDriveFile(new Blob(["hello gzip"]), "notes.txt", { ext: "gz", mime: "application/gzip" });
	assert.deepEqual([...new Uint8Array(await gz.arrayBuffer()).subarray(0, 2)], [0x1f, 0x8b]);
	const back = await convert.convertDriveFile(gz, "notes.txt.gz", { ext: "txt", mime: "application/octet-stream" });
	assert.equal(await back.text(), "hello gzip");
});

/** Builds a minimal but structurally valid SFNT with head + a filler table. */
function syntheticSfnt() {
	const head = new Uint8Array(54);
	const headView = new DataView(head.buffer);
	headView.setUint32(4, 0x00010000, false); // fontRevision 1.0
	headView.setUint32(8, 0xdeadbeef, false); // stale checkSumAdjustment
	headView.setUint32(12, 0x5f0f3cf5, false); // magic
	const filler = new Uint8Array(200).map((_, i) => i % 251);
	const tables = [["head", head], ["zzzz", filler]];
	const size = 12 + tables.length * 16 + tables.reduce((sum, [, data]) => sum + data.length + ((4 - (data.length % 4)) % 4), 0);
	const out = new Uint8Array(size);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x00010000, false);
	view.setUint16(4, tables.length, false);
	let offset = 12 + tables.length * 16;
	tables.forEach(([tag, data], i) => {
		const at = 12 + i * 16;
		out.set(new TextEncoder().encode(tag), at);
		view.setUint32(at + 4, convert.sfntChecksum(data), false);
		view.setUint32(at + 8, offset, false);
		view.setUint32(at + 12, data.length, false);
		out.set(data, offset);
		offset += data.length + ((4 - (data.length % 4)) % 4);
	});
	return out;
}

test("ttf -> woff -> ttf round trip keeps tables and fixes checksum adjustment", async () => {
	const sfnt = syntheticSfnt();
	const woff = await convert.sfntToWoff(sfnt);
	assert.equal(new TextDecoder().decode(woff.subarray(0, 4)), "wOFF");
	const back = await convert.woffToSfnt(woff);
	const view = new DataView(back.buffer, back.byteOffset);
	assert.equal(view.getUint32(0, false), 0x00010000);
	assert.equal(view.getUint16(4, false), 2);
	// Whole-font checksum must be the magic constant once adjustment is set.
	assert.equal(convert.sfntChecksum(back), 0xb1b0afba);
	const converted = await convert.convertDriveFile(new Blob([sfnt]), "f.ttf", { ext: "woff", mime: "font/woff" });
	assert.equal(new TextDecoder().decode(new Uint8Array(await converted.arrayBuffer()).subarray(0, 4)), "wOFF");
	await assert.rejects(convert.woffToSfnt(new TextEncoder().encode("wOF2....")), /WOFF2/);
});

test("epub write/read round trip and txt/html/md conversion", async () => {
	const book = {
		title: "Test Book", author: "Jane Doe",
		chapters: [
			{ title: "One", html: "<h1>One</h1><p>Hello <em>world</em>.</p>" },
			{ title: "Two", html: "<h1>Two</h1><p>Second chapter.</p>" },
		],
	};
	const epub = await convert.writeEpub(book);
	const entries = await convert.readZip(epub);
	assert.equal(entries[0].name, "mimetype");
	assert.equal(new TextDecoder().decode(entries[0].data), "application/epub+zip");
	const back = await convert.readEpub(epub);
	assert.equal(back.title, "Test Book");
	assert.equal(back.author, "Jane Doe");
	assert.deepEqual(back.chapters.map((c) => c.title), ["One", "Two"]);
	const txt = await convert.convertDriveFile(new Blob([epub]), "book.epub", { ext: "txt", mime: "text/plain" });
	assert.match(await txt.text(), /Hello world\./);
	const md = await convert.convertDriveFile(new Blob([epub]), "book.epub", { ext: "md", mime: "text/markdown" });
	assert.match(await md.text(), /# Test Book/);
	// XHTML chapters: void elements self-close, named entities become numeric.
	const messy = await convert.writeEpub({ title: "M", author: "", chapters: [{ title: "C", html: "<p>a&nbsp;b<br>c &copy; d</p><hr>" }] });
	const messyChapter = new TextDecoder().decode((await convert.readZip(messy)).find((e) => e.name.endsWith("chap1.xhtml")).data);
	assert.match(messyChapter, /a&#160;b<br\/>c &#169; d/);
	assert.match(messyChapter, /<hr\/>/);
	const fromMd = await convert.convertDriveFile(new Blob(["# My Title\n\nFirst para.\n\n## Next\n\nMore.\n"]), "notes.md", { ext: "epub", mime: "application/epub+zip" });
	const reread = await convert.readEpub(new Uint8Array(await fromMd.arrayBuffer()));
	assert.equal(reread.title, "My Title");
	assert.equal(reread.chapters.length, 2);
});

test("fb2 reading with nested sections, then epub conversion", async () => {
	const fb2 = `<?xml version="1.0" encoding="UTF-8"?>
<FictionBook xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info><author><first-name>Lev</first-name><last-name>Tolstoy</last-name></author>
<book-title>War &amp; Peace</book-title></title-info></description>
<body>
<section><title><p>Part One</p></title><p>It was <emphasis>July</emphasis>.</p>
<section><title><p>Chapter 1</p></title><p>Nested text.</p></section></section>
<section><title><p>Part Two</p></title><p>The end.</p></section>
</body></FictionBook>`;
	const book = convert.readFb2(new TextEncoder().encode(fb2));
	assert.equal(book.title, "War & Peace");
	assert.equal(book.author, "Lev Tolstoy");
	assert.equal(book.chapters.length, 2);
	assert.match(book.chapters[0].html, /<em>July<\/em>/);
	assert.match(book.chapters[0].html, /Nested text/);
	const epub = await convert.convertDriveFile(new Blob([fb2]), "book.fb2", { ext: "epub", mime: "application/epub+zip" });
	const back = await convert.readEpub(new Uint8Array(await epub.arrayBuffer()));
	assert.equal(back.title, "War & Peace");
	assert.equal(back.chapters.length, 2);
	const txt = await convert.convertDriveFile(new Blob([fb2]), "book.fb2", { ext: "txt", mime: "text/plain" });
	assert.match(await txt.text(), /The end\./);
});
