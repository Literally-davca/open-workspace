import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { createXlsxFromWorkbookJson } from "@mailflare/plugin-sdk/host/lib/workspace/files";
import {
	archiveListingJson, archiveListingText, assertArchiveInputSize, gunzipBytes, gzipBytes,
	readTar, readZip, writeTar, writeZip, type ArchiveEntry,
} from "./drive-convert-archive";
import { readEpub, readFb2, writeEpub, escapeXml, type Ebook } from "./drive-convert-ebook";
import { sfntToWoff, woffToSfnt } from "./drive-convert-font";
import {
	decodeBmp, decodeNetpbm, decodeTga, decodeTiff, encodeBmp, encodeGif, encodeIco,
	encodePbm, encodePgm, encodePpm, encodeTga, type RgbaImage,
} from "./drive-convert-image";

export {
	archiveListingJson, archiveListingText, crc32, gunzipBytes, gzipBytes, readTar, readZip,
	sanitizeArchivePath, writeTar, writeZip, MAX_ARCHIVE_ENTRIES, MAX_ARCHIVE_TOTAL_BYTES,
} from "./drive-convert-archive";
export { readEpub, readFb2, writeEpub } from "./drive-convert-ebook";
export { sfntToWoff, woffToSfnt, sfntChecksum } from "./drive-convert-font";
export {
	decodeBmp, decodeNetpbm, decodeTga, decodeTiff, encodeBmp, encodeGif, encodeIco,
	encodePbm, encodePgm, encodePpm, encodeTga,
} from "./drive-convert-image";
import {
	blocksToDocx, blocksToHtml, blocksToMarkdown, blocksToOdt, blocksToRtf, blocksToText,
	docxToBlocks, htmlToBlocks, ipynbToMarkdown, ipynbToPython, markdownToBlocks, odtToBlocks,
	orgToMarkdown, rstToMarkdown, rtfToBlocks, texToMarkdown, textToBlocks, wikiToMarkdown,
	type DocBlock,
} from "./drive-convert-docs";
import {
	convertDataFormat, odsToRows, rowsToOds, rowsToXlsx, xlsxToRows, type DataFormat,
} from "./drive-convert-data";

/**
 * Local file conversion, in the spirit of VERT (https://github.com/VERT-sh/VERT,
 * AGPL-3.0 — the same licence as Open Workspace). No VERT code is copied: this
 * is an original implementation on browser primitives (canvas, WebAudio),
 * the single-thread FFmpeg WebAssembly core (@ffmpeg/core, GPL-2.0-or-later,
 * loaded lazily from /convert/ffmpeg/ — see scripts/copy-ffmpeg-assets.mjs)
 * for audio/video, plus the existing Gotenberg route for office -> PDF, so
 * files never leave the device except for that already-configured document
 * converter.
 * is an original implementation on browser primitives (canvas, WebAudio) plus
 * the existing Gotenberg route for office -> PDF, so files never leave the
 * device except for that already-configured document converter. Formats
 * the canvas cannot do (BMP/ICO/GIF/Netpbm/TGA/TIFF, ZIP/TAR/gzip,
 * TTF/OTF<->WOFF, EPUB/FB2) are implemented from their specifications in
 * the sibling drive-convert-*.ts modules; AVIF encoding is attempted via
 * canvas and reported honestly when the browser silently returns PNG
 * instead (currently every major browser), and WOFF2/HEIC depend on what
 * the browser itself can decode.
 * the existing Gotenberg route for office formats, so files never leave the
 * device except for that already-configured document converter. Document and
 * data conversions (Pandoc-like: docx/odt/rtf/md/html/tex/org/rst/wiki/ipynb,
 * json/yaml/toml/xml/ini, csv/tsv/xlsx/ods) live in drive-convert-docs.ts and
 * drive-convert-data.ts and also run locally; EPUB is handled elsewhere.
 */

export type ConvertTarget = {
	ext: string;
	mime: string;
	/** i18n key suffix under drive.convert.* for a human label, if any. */
	labelKey?: string;
	/** Conversion runs on the server converter (Gotenberg) instead of locally. */
	server?: boolean;
	/** Conversion runs in the FFmpeg WASM engine (downloaded once, ~31 MB). */
	ffmpeg?: boolean;
};

export type ConvertOptions = {
	/** 0..1 for lossy image formats. */
	quality?: number;
	/** Longest edge in px for images; 0/undefined keeps the original size. */
	maxDimension?: number;
	/** Rotate image by this many degrees (multiple of 90). */
	rotate?: number;
	grayscale?: boolean;
	/** Output sample rate for audio; undefined keeps the source rate. */
	sampleRate?: number;
	mono?: boolean;
	/** FFmpeg progress, 0..1. Only called for ffmpeg targets. */
	onProgress?: (ratio: number) => void;
};

/**
 * Largest audio/video input the FFmpeg engine accepts. The whole file is
 * held in the WASM heap (input + output + decode buffers), and the 32-bit
 * core cannot address more than ~2 GB; 200 MB keeps ordinary files working
 * without taking the tab down on long videos.
 */
export const FFMPEG_MAX_INPUT_BYTES = 200 * 1024 * 1024;
/** GIF exports are capped to the first seconds; a full-length GIF is huge. */
export const FFMPEG_GIF_MAX_SECONDS = 15;

// MIDI (.mid) is deliberately absent: FFmpeg has no MIDI synth, so it cannot
// render one to audio. Everything else here is a format the core demuxes and
// decodes natively (WMA/AMR/AIFF included).
const AUDIO_EXTS = new Set(["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus", "wma", "aiff", "aif", "amr", "mka", "weba"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "avi", "m4v", "flv", "wmv", "mpg", "mpeg", "ts", "mts", "3gp", "ogv", "asf", "vob"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "ico", "tif", "tiff", "ppm", "pgm", "pbm", "pnm", "tga", "heic", "heif"]);
/** Image inputs decoded by our own parsers because canvas cannot. */
const PURE_DECODE_IMAGE_EXTS = new Set(["ppm", "pgm", "pbm", "pnm", "tga", "tif", "tiff"]);
const FONT_EXTS = new Set(["ttf", "otf", "woff"]);
const OFFICE_EXTS = new Set(["doc", "docx", "odt", "rtf", "xls", "xlsx", "ods", "ppt", "pptx", "odp"]);
const TEXT_EXTS = new Set(["txt", "md", "markdown", "html", "htm", "csv", "tsv", "json", "xml", "log"]);
const CONVERT_MIME: Record<string, string> = {
	pdf: "application/pdf",
	md: "text/markdown",
	html: "text/html",
	txt: "text/plain",
	py: "text/x-python",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	odt: "application/vnd.oasis.opendocument.text",
	rtf: "application/rtf",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ods: "application/vnd.oasis.opendocument.spreadsheet",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	odp: "application/vnd.oasis.opendocument.presentation",
	csv: "text/csv",
	tsv: "text/tab-separated-values",
	json: "application/json",
	yaml: "application/yaml",
	toml: "application/toml",
	xml: "application/xml",
	ini: "text/plain",
};

export function convertExtensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export function convertedName(name: string, ext: string): string {
	// Compound archive extensions strip as one unit: a.tar.gz -> a.zip.
	const compound = /\.(?:tar\.gz|tgz)$/i.exec(name);
	const dot = name.lastIndexOf(".");
	const stem = (compound ? name.slice(0, compound.index) : dot > 0 ? name.slice(0, dot) : name) || "file";
	return `${stem}.${ext}`;
}

const AUDIO_TARGETS: ConvertTarget[] = [
	{ ext: "mp3", mime: "audio/mpeg", ffmpeg: true },
	{ ext: "m4a", mime: "audio/mp4", ffmpeg: true },
	{ ext: "ogg", mime: "audio/ogg", ffmpeg: true },
	{ ext: "opus", mime: "audio/opus", ffmpeg: true },
	{ ext: "flac", mime: "audio/flac", ffmpeg: true },
	{ ext: "aac", mime: "audio/aac", ffmpeg: true },
	// WAV keeps the WebAudio fast path (no engine download) when the browser
	// can decode the source; FFmpeg is the fallback for WMA/AMR/AIFF & co.
	{ ext: "wav", mime: "audio/wav", ffmpeg: true },
];

const VIDEO_TARGETS: ConvertTarget[] = [
	{ ext: "mp4", mime: "video/mp4", ffmpeg: true },
	{ ext: "webm", mime: "video/webm", ffmpeg: true },
	{ ext: "mkv", mime: "video/x-matroska", ffmpeg: true },
	{ ext: "mov", mime: "video/quicktime", ffmpeg: true },
	{ ext: "gif", mime: "image/gif", labelKey: "gifShort", ffmpeg: true },
	{ ext: "mp3", mime: "audio/mpeg", labelKey: "audioExtract", ffmpeg: true },
	{ ext: "wav", mime: "audio/wav", labelKey: "audioExtract", ffmpeg: true },
	{ ext: "png", mime: "image/png", labelKey: "videoPoster" },
	{ ext: "jpg", mime: "image/jpeg", labelKey: "videoPoster" },
];
/** Canonical source kind, folding .tar.gz/.tgz into "tar.gz". */
export function convertKindOf(name: string): string {
	if (/\.(?:tar\.gz|tgz)$/i.test(name)) return "tar.gz";
	const ext = convertExtensionOf(name);
	return ext === "gzip" ? "gz" : ext;
}

/** Target formats offered for a file, or [] when nothing sensible applies. */
export function convertTargetsFor(name: string, contentType = ""): ConvertTarget[] {
	const ext = convertExtensionOf(name);
	const kind = convertKindOf(name);
	const mime = contentType.toLowerCase();
	const raster: ConvertTarget[] = [
		{ ext: "png", mime: "image/png" },
		{ ext: "jpg", mime: "image/jpeg" },
		{ ext: "webp", mime: "image/webp" },
		{ ext: "avif", mime: "image/avif" },
		{ ext: "bmp", mime: "image/bmp" },
		{ ext: "gif", mime: "image/gif" },
		{ ext: "ico", mime: "image/x-icon" },
		{ ext: "ppm", mime: "image/x-portable-pixmap" },
		{ ext: "pgm", mime: "image/x-portable-graymap" },
		{ ext: "pbm", mime: "image/x-portable-bitmap" },
		{ ext: "tga", mime: "image/x-tga" },
	];
	const sameRaster = (target: ConvertTarget) =>
		target.ext === ext || (ext === "jpeg" && target.ext === "jpg");
	if (ext === "svg" || mime === "image/svg+xml") return raster;
	if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) {
		return [...raster.filter((target) => !sameRaster(target)), { ext: "svg", mime: "image/svg+xml", labelKey: "svgWrap" }];
	}
	if (kind === "zip" || kind === "tar" || kind === "tar.gz") {
		const listing: ConvertTarget[] = [
			{ ext: "txt", mime: "text/plain", labelKey: "archiveList" },
			{ ext: "json", mime: "application/json", labelKey: "archiveList" },
		];
		if (kind === "zip") return [{ ext: "tar", mime: "application/x-tar" }, { ext: "tar.gz", mime: "application/gzip" }, ...listing];
		if (kind === "tar") return [{ ext: "zip", mime: "application/zip" }, { ext: "tar.gz", mime: "application/gzip" }, ...listing];
		return [{ ext: "zip", mime: "application/zip" }, { ext: "tar", mime: "application/x-tar" }, ...listing];
	}
	if (kind === "gz") {
		// A lone .gz holds one file; offer its inner extension when the name
		// carries one (notes.txt.gz -> txt), otherwise a generic download.
		const inner = convertExtensionOf(name.replace(/\.(?:gz|gzip)$/i, ""));
		const innerMime: Record<string, string> = {
			txt: "text/plain", md: "text/markdown", html: "text/html", csv: "text/csv",
			json: "application/json", xml: "application/xml", pdf: "application/pdf",
			png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
			zip: "application/zip", tar: "application/x-tar", epub: "application/epub+zip",
		};
		return inner
			? [{ ext: inner, mime: innerMime[inner] ?? "application/octet-stream", labelKey: "decompressed" }]
			: [{ ext: "bin", mime: "application/octet-stream", labelKey: "decompressed" }];
	}
	if (FONT_EXTS.has(ext)) {
		return ext === "woff" ? [{ ext: "ttf", mime: "font/ttf" }] : [{ ext: "woff", mime: "font/woff" }];
	}
	// WOFF2 is intentionally absent: brotli is missing from Chrome's
	// CompressionStream and the glyf transform needs a real font engine.
	if (ext === "epub") {
		return [
			{ ext: "txt", mime: "text/plain" },
			{ ext: "html", mime: "text/html" },
			{ ext: "md", mime: "text/markdown" },
		];
	}
	if (ext === "fb2") {
		return [
			{ ext: "txt", mime: "text/plain" },
			{ ext: "html", mime: "text/html" },
			{ ext: "md", mime: "text/markdown" },
			{ ext: "epub", mime: "application/epub+zip" },
		];
	}
	if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) {
		return AUDIO_TARGETS.filter((target) => target.ext !== ext || ext === "wav")
			.map((target) => (ext === "wav" && target.ext === "wav" ? { ...target, labelKey: "wavResample" } : target));
	}
	if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) {
		return VIDEO_TARGETS.filter((target) => target.ext !== ext);
	}
	const target = (targetExt: string): ConvertTarget => ({
		ext: targetExt,
		mime: CONVERT_MIME[targetExt] ?? "application/octet-stream",
	});
	const serverTarget = (targetExt: string): ConvertTarget => ({ ...target(targetExt), server: true });
	const targets = (...exts: string[]) => exts.map((entry) => (entry.startsWith("server:") ? serverTarget(entry.slice(7)) : target(entry)));

	// Native Open Workspace formats: .opendocs is editor HTML (converts like
	// .html), .openslides is a PPTX zip (server targets like .pptx) and
	// .opensheets is workbook JSON (exports to .xlsx locally). Without these
	// the Drive menu had no Convert item for the app's own files.
	if (ext === "opendocs" || ext === "epdoc" || mime.includes("open-workspace.docs") || mime.includes("ep-workspace.doc")) {
		return [...targets("docx", "odt", "rtf", "md", "html", "txt"), { ext: "epub", mime: "application/epub+zip" }, ...targets("server:pdf")];
	}
	if (ext === "openslides" || ext === "epslides" || mime.includes("open-workspace.slides")) {
		return targets("server:pdf", "server:pptx", "server:odp", "server:txt", "server:html");
	}
	if (ext === "opensheets" || ext === "epsheet" || mime.includes("open-workspace.sheets") || mime.includes("ep-workspace.sheet")) {
		return targets("xlsx");
	}
	// Binary office formats only the server converter can read. PDF stays the
	// first/default target, as before.
	if (ext === "doc") return targets("server:pdf", "server:docx", "server:odt", "server:txt", "server:html");
	if (ext === "xls") return targets("server:pdf", "server:xlsx", "server:ods", "server:txt", "server:html");
	if (ext === "ppt") return targets("server:pdf", "server:pptx", "server:odp", "server:txt", "server:html");
	if (ext === "pptx") return targets("server:pdf", "server:odp", "server:txt", "server:html");
	if (ext === "odp") return targets("server:pdf", "server:pptx", "server:txt", "server:html");
	// Zip-based office documents convert locally; PDF via the server.
	if (ext === "docx") return targets("server:pdf", "md", "html", "txt", "odt", "rtf");
	if (ext === "odt") return targets("server:pdf", "md", "html", "txt", "docx", "rtf");
	if (ext === "rtf") return targets("server:pdf", "md", "html", "txt", "docx", "odt");
	if (ext === "xlsx") return targets("server:pdf", "csv", "tsv", "json", "yaml", "md", "html", "txt", "ods");
	if (ext === "ods") return targets("server:pdf", "csv", "tsv", "json", "yaml", "md", "html", "txt", "xlsx");
	if (OFFICE_EXTS.has(ext)) return [serverTarget("pdf")];
	if (ext === "csv") return targets("xlsx", "ods", "json", "yaml", "md", "html", "tsv", "txt", "server:pdf");
	if (ext === "tsv") return targets("xlsx", "ods", "json", "yaml", "md", "html", "csv", "txt");
	if (ext === "json") return targets("yaml", "toml", "xml", "ini", "csv", "xlsx", "txt");
	if (ext === "yaml" || ext === "yml") return targets("json", "toml", "xml", "ini", "txt");
	if (ext === "toml") return targets("json", "yaml", "xml", "ini", "txt");
	if (ext === "xml") return targets("json", "yaml", "toml", "txt");
	if (ext === "ini" || ext === "cfg" || ext === "conf") return targets("json", "yaml", "toml", "xml", "txt");
	if (ext === "md" || ext === "markdown") return [...targets("html", "docx", "odt", "rtf", "txt"), { ext: "epub", mime: "application/epub+zip" }, { ext: "gz", mime: "application/gzip" }, ...targets("server:pdf")];
	if (ext === "html" || ext === "htm") return [...targets("md", "docx", "odt", "rtf", "txt"), { ext: "epub", mime: "application/epub+zip" }, { ext: "gz", mime: "application/gzip" }, ...targets("server:pdf")];
	if (ext === "tex" || ext === "latex" || ext === "org" || ext === "rst" || ext === "wiki") {
		return targets("md", "html", "txt", "docx", "odt", "rtf");
	}
	if (ext === "ipynb") return targets("md", "html", "py", "txt", "docx", "odt", "rtf");
	if (TEXT_EXTS.has(ext) || mime.startsWith("text/")) {
		return [...targets("md", "html", "docx", "odt", "rtf"), { ext: "epub", mime: "application/epub+zip" }, { ext: "gz", mime: "application/gzip" }, ...targets("server:pdf")].filter((entry) => entry.ext !== ext);
	}
	return [];
}

export function isConvertible(name: string, contentType = ""): boolean {
	return convertTargetsFor(name, contentType).length > 0;
}

/* ------------------------------------------------------------------ text -- */

export function parseDelimited(text: string, delimiter = ","): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	const src = text.replace(/^\uFEFF/, "");
	for (let i = 0; i < src.length; i += 1) {
		const ch = src[i]!;
		if (quoted) {
			if (ch === '"') {
				if (src[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
			} else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === delimiter) { row.push(cell); cell = ""; }
		else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i += 1;
			row.push(cell); cell = "";
			if (row.some((value) => value !== "")) rows.push(row);
			row = [];
		} else cell += ch;
	}
	row.push(cell);
	if (row.some((value) => value !== "")) rows.push(row);
	return rows;
}

export function serializeDelimited(rows: string[][], delimiter = ","): string {
	const escape = (value: string) =>
		value.includes(delimiter) || /["\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
	return rows.map((row) => row.map(escape).join(delimiter)).join("\r\n") + "\r\n";
}

export function delimitedToJson(text: string, delimiter = ","): string {
	const rows = parseDelimited(text, delimiter);
	if (rows.length === 0) return "[]\n";
	const [head, ...rest] = rows;
	const records = rest.map((row) => Object.fromEntries(head!.map((key, idx) => [key || `column${idx + 1}`, row[idx] ?? ""])));
	return `${JSON.stringify(records, null, 2)}\n`;
}

export function jsonToDelimited(text: string, delimiter = ","): string {
	const data: unknown = JSON.parse(text);
	const list = Array.isArray(data) ? data : [data];
	if (list.length === 0) return "";
	if (list.every((entry) => entry === null || typeof entry !== "object")) {
		return serializeDelimited([["value"], ...list.map((entry) => [String(entry ?? "")])], delimiter);
	}
	const keys: string[] = [];
	for (const entry of list) {
		if (entry && typeof entry === "object") {
			for (const key of Object.keys(entry as Record<string, unknown>)) if (!keys.includes(key)) keys.push(key);
		}
	}
	const cell = (value: unknown) => (value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));
	return serializeDelimited([keys, ...list.map((entry) => keys.map((key) => cell((entry as Record<string, unknown> | null)?.[key])))], delimiter);
}

export function delimitedToMarkdownTable(text: string, delimiter = ","): string {
	const rows = parseDelimited(text, delimiter);
	if (rows.length === 0) return "";
	const width = Math.max(...rows.map((row) => row.length));
	const pad = (row: string[]) => Array.from({ length: width }, (_, idx) => (row[idx] ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
	const [head, ...rest] = rows;
	return [`| ${pad(head!).join(" | ")} |`, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rest.map((row) => `| ${pad(row).join(" | ")} |`)].join("\n") + "\n";
}

function escapeHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Small Markdown -> HTML for the subset people keep in Drive (headings, lists, emphasis, links, code, tables pass through as text). */
export function markdownToHtml(markdown: string, title = "Document"): string {
	const inline = (value: string) =>
		escapeHtml(value)
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
			.replace(/\[([^\]]+)\]\((https?:[^)\s]+|mailto:[^)\s]+)\)/g, '<a href="$2">$1</a>');
	const blocks: string[] = [];
	let list: { tag: "ul" | "ol"; items: string[] } | null = null;
	let code: string[] | null = null;
	const flushList = () => { if (list) { blocks.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${list.tag}>`); list = null; } };
	for (const line of markdown.split(/\r?\n/)) {
		if (line.trim().startsWith("```")) {
			if (code) { blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`); code = null; } else { flushList(); code = []; }
			continue;
		}
		if (code) { code.push(line); continue; }
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
		const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
		if (heading) { flushList(); blocks.push(`<h${heading[1]!.length}>${inline(heading[2]!)}</h${heading[1]!.length}>`); }
		else if (bullet || numbered) {
			const tag = bullet ? "ul" : "ol";
			if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
			list.items.push((bullet ?? numbered)![1]!);
		} else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushList(); blocks.push("<hr>"); }
		else if (line.trim()) { flushList(); blocks.push(`<p>${inline(line.trim())}</p>`); }
		else flushList();
	}
	if (code) blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
	flushList();
	return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.6}table{border-collapse:collapse}td,th{border:1px solid #d1d5db;padding:6px 10px}pre{background:#f3f4f6;padding:12px;overflow:auto}</style></head>\n<body>\n${blocks.join("\n")}\n</body>\n</html>\n`;
}

/** HTML -> plain text / Markdown using the DOM when available, regex fallback otherwise. */
export function htmlToText(html: string): string {
	if (typeof DOMParser !== "undefined") {
		const doc = new DOMParser().parseFromString(html, "text/html");
		doc.querySelectorAll("script,style,noscript").forEach((node) => node.remove());
		doc.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
		doc.querySelectorAll("p,div,h1,h2,h3,h4,h5,h6,li,tr,blockquote,pre").forEach((node) => node.append("\n"));
		return (doc.body?.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
	}
	return html.replace(/<head[\s\S]*?<\/head>/gi, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function htmlToMarkdown(html: string): string {
	if (typeof DOMParser === "undefined") {
		// Regex fallback (tests / non-DOM runtimes): headings, emphasis,
		// links and list items survive; the rest degrades to plain text.
		const marked = html
			.replace(/<head[\s\S]*?<\/head>/gi, "")
			.replace(/<script[\s\S]*?<\/script>/gi, "")
			.replace(/<style[\s\S]*?<\/style>/gi, "")
			.replace(/<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => `\n\n${"#".repeat(Number(level))} ${inner.replace(/<[^>]+>/g, "").trim()}\n\n`)
			.replace(/<strong(?:\s[^>]*)?>([\s\S]*?)<\/strong>/gi, "**$1**")
			.replace(/<b(?:\s[^>]*)?>([\s\S]*?)<\/b>/gi, "**$1**")
			.replace(/<em(?:\s[^>]*)?>([\s\S]*?)<\/em>/gi, "*$1*")
			.replace(/<i(?:\s[^>]*)?>([\s\S]*?)<\/i>/gi, "*$1*")
			.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
			.replace(/<li(?:\s[^>]*)?>/gi, "\n- ")
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|li|tr|blockquote|pre|ul|ol)>/gi, "\n\n")
			.replace(/<[^>]+>/g, "")
			.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
		return marked.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
	}
	const doc = new DOMParser().parseFromString(html, "text/html");
	doc.querySelectorAll("script,style,noscript").forEach((node) => node.remove());
	const inline = (node: Node): string => {
		if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
		if (!(node instanceof Element)) return "";
		const inner = Array.from(node.childNodes).map(inline).join("");
		switch (node.tagName.toLowerCase()) {
			case "strong": case "b": return inner.trim() ? `**${inner}**` : inner;
			case "em": case "i": return inner.trim() ? `*${inner}*` : inner;
			case "s": case "del": return inner.trim() ? `~~${inner}~~` : inner;
			case "code": return `\`${inner}\``;
			case "br": return "\n";
			case "a": { const href = node.getAttribute("href") ?? ""; return href ? `[${inner}](${href})` : inner; }
			case "img": { const src = node.getAttribute("src") ?? ""; return src ? `![${node.getAttribute("alt") ?? ""}](${src})` : ""; }
			default: return inner;
		}
	};
	const block = (node: Element): string => {
		const tag = node.tagName.toLowerCase();
		if (/^h[1-6]$/.test(tag)) return `${"#".repeat(Number(tag[1]))} ${inline(node).trim()}`;
		if (tag === "hr") return "---";
		if (tag === "pre") return `\`\`\`\n${node.textContent ?? ""}\n\`\`\``;
		if (tag === "blockquote") return Array.from(node.children).map(block).join("\n\n").split("\n").map((line) => `> ${line}`).join("\n");
		if (tag === "ul" || tag === "ol") {
			return Array.from(node.children).filter((child) => child.tagName.toLowerCase() === "li")
				.map((li, idx) => `${tag === "ol" ? `${idx + 1}.` : "-"} ${inline(li).trim()}`).join("\n");
		}
		if (tag === "table") {
			const rows = Array.from(node.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map((cell) => inline(cell).trim().replace(/\|/g, "\\|")));
			if (rows.length === 0) return "";
			const [head, ...rest] = rows;
			return [head, head!.map(() => "---"), ...rest].map((row) => `| ${row!.join(" | ")} |`).join("\n");
		}
		return inline(node).trim();
	};
	const body = doc.body;
	if (!body) return "";
	return Array.from(body.children).map(block).filter((part) => part.trim()).join("\n\n") + "\n";
}

export function textToHtml(text: string, title = "Document"): string {
	const paragraphs = text.split(/\n{2,}/).map((part) => `<p>${escapeHtml(part.trim()).replace(/\n/g, "<br>")}</p>`).join("\n");
	return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.6}</style></head>\n<body>\n${paragraphs}\n</body>\n</html>\n`;
}

/* ----------------------------------------------------------------- audio -- */

/** Interleaved PCM16 WAV from per-channel float samples (original encoder). */
export function encodeWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
	const channelCount = Math.max(1, channels.length);
	const frames = channels[0]?.length ?? 0;
	const bytesPerSample = 2;
	const blockAlign = channelCount * bytesPerSample;
	const dataSize = frames * blockAlign;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);
	const writeText = (offset: number, value: string) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
	writeText(0, "RIFF"); view.setUint32(4, 36 + dataSize, true); writeText(8, "WAVE");
	writeText(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
	view.setUint16(22, channelCount, true); view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * blockAlign, true); view.setUint16(32, blockAlign, true);
	view.setUint16(34, 16, true); writeText(36, "data"); view.setUint32(40, dataSize, true);
	let offset = 44;
	for (let frame = 0; frame < frames; frame += 1) {
		for (let channel = 0; channel < channelCount; channel += 1) {
			const sample = Math.max(-1, Math.min(1, channels[channel]?.[frame] ?? 0));
			view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
			offset += 2;
		}
	}
	return buffer;
}

function resampleChannel(input: Float32Array, fromRate: number, toRate: number): Float32Array {
	if (fromRate === toRate) return input;
	const length = Math.max(1, Math.round((input.length * toRate) / fromRate));
	const out = new Float32Array(length);
	const ratio = fromRate / toRate;
	for (let i = 0; i < length; i += 1) {
		const pos = i * ratio;
		const idx = Math.floor(pos);
		const frac = pos - idx;
		const a = input[idx] ?? 0;
		const b = input[Math.min(input.length - 1, idx + 1)] ?? a;
		out[i] = a + (b - a) * frac;
	}
	return out;
}

/* --------------------------------------------------------------- browser -- */

function canvasToBlobChecked(canvas: HTMLCanvasElement, target: ConvertTarget, quality?: number): Promise<Blob> {
	return new Promise<Blob>((resolve, reject) =>
		canvas.toBlob((out) => {
			if (!out) { reject(new Error("Image conversion failed")); return; }
			// Canvas silently falls back to PNG for encoders it lacks (AVIF
			// everywhere today, WebP in Safari) — never hand back a PNG
			// wearing another format's name.
			if (out.type !== target.mime) {
				reject(new Error(target.ext === "avif"
					? "This browser cannot encode AVIF images (no major browser's canvas can yet); try WebP or PNG instead"
					: `This browser cannot encode ${target.ext.toUpperCase()} images; try PNG or JPG instead`));
				return;
			}
			resolve(out);
		}, target.mime, quality ?? 0.92),
	);
}

async function decodeImageSource(blob: Blob, name: string): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
	const ext = convertExtensionOf(name);
	if (PURE_DECODE_IMAGE_EXTS.has(ext)) {
		const bytes = new Uint8Array(await blob.arrayBuffer());
		const image: RgbaImage = ext === "tga" ? decodeTga(bytes)
			: ext === "tif" || ext === "tiff" ? await decodeTiff(bytes)
			: decodeNetpbm(bytes);
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas is not available");
		ctx.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
		return { source: canvas, width: image.width, height: image.height, close: () => undefined };
	}
	try {
		const bitmap = await createImageBitmap(blob);
		return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
	} catch {
		if (ext === "heic" || ext === "heif") {
			throw new Error("This browser cannot decode HEIC/HEIF photos (Safari usually can); convert the photo to JPEG first or open this page in Safari");
		}
		if (ext === "bmp") {
			// Rare engines without BMP in createImageBitmap: decode it ourselves.
			const image = decodeBmp(new Uint8Array(await blob.arrayBuffer()));
			const canvas = document.createElement("canvas");
			canvas.width = image.width;
			canvas.height = image.height;
			canvas.getContext("2d")?.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
			return { source: canvas, width: image.width, height: image.height, close: () => undefined };
		}
		throw new Error(`This browser cannot decode ${ext ? ext.toUpperCase() : "this"} images`);
	}
}

async function convertImage(blob: Blob, name: string, target: ConvertTarget, options: ConvertOptions): Promise<Blob> {
	const ext = convertExtensionOf(name);
	const untouched = !options.rotate && !options.maxDimension && !options.grayscale;
	if (target.ext === "svg" && untouched && !PURE_DECODE_IMAGE_EXTS.has(ext)) {
		// Raster -> SVG can only wrap the bitmap; say so in the UI label.
		// Wrap the original bytes when nothing transforms them.
		const dataUrl = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(new Error("Could not read the image"));
			reader.readAsDataURL(blob);
		});
		const bitmap = await createImageBitmap(blob).catch(() => null);
		const width = bitmap?.width ?? 800;
		const height = bitmap?.height ?? 600;
		bitmap?.close();
		return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="${dataUrl}"/></svg>\n`], { type: target.mime });
	}
	const decoded = await decodeImageSource(blob, name);
	try {
		const rotate = ((options.rotate ?? 0) % 360 + 360) % 360;
		const swap = rotate === 90 || rotate === 270;
		let width = swap ? decoded.height : decoded.width;
		let height = swap ? decoded.width : decoded.height;
		// ICO payloads cap at 256 px; scale down instead of failing.
		const max = target.ext === "ico" ? Math.min(options.maxDimension || 256, 256) : options.maxDimension ?? 0;
		if (max > 0 && Math.max(width, height) > max) {
			const scale = max / Math.max(width, height);
			width = Math.max(1, Math.round(width * scale));
			height = Math.max(1, Math.round(height * scale));
		}
		if (width * height > 100 * 1024 * 1024) throw new Error("Image is too large to convert in the browser");
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas is not available");
		if (target.ext === "jpg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height); }
		if (options.grayscale) ctx.filter = "grayscale(1)";
		ctx.translate(width / 2, height / 2);
		ctx.rotate((rotate * Math.PI) / 180);
		const drawW = swap ? height : width;
		const drawH = swap ? width : height;
		ctx.drawImage(decoded.source, -drawW / 2, -drawH / 2, drawW, drawH);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.filter = "none";
		if (target.ext === "svg") {
			const dataUrl = canvas.toDataURL("image/png");
			return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="${dataUrl}"/></svg>\n`], { type: target.mime });
		}
		if (["png", "jpg", "webp", "avif"].includes(target.ext)) return canvasToBlobChecked(canvas, target, options.quality);
		if (target.ext === "ico") {
			const png = await canvasToBlobChecked(canvas, { ext: "png", mime: "image/png" });
			return new Blob([encodeIco(new Uint8Array(await png.arrayBuffer()), width, height) as BlobPart], { type: target.mime });
		}
		const pixels = ctx.getImageData(0, 0, width, height);
		const image: RgbaImage = { width, height, data: pixels.data };
		const encoders: Record<string, (img: RgbaImage) => Uint8Array> = {
			bmp: encodeBmp, gif: encodeGif, ppm: encodePpm, pgm: encodePgm, pbm: encodePbm, tga: encodeTga,
		};
		const encoder = encoders[target.ext];
		if (!encoder) throw new Error(`Unsupported image target format: ${target.ext}`);
		return new Blob([encoder(image) as BlobPart], { type: target.mime });
	} finally {
		decoded.close();
	}
}

async function convertAudio(blob: Blob, options: ConvertOptions): Promise<Blob> {
	const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!AudioCtor) throw new Error("WebAudio is not available in this browser");
	const ctx = new AudioCtor();
	try {
		const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
		const rate = options.sampleRate ?? decoded.sampleRate;
		let channels = Array.from({ length: decoded.numberOfChannels }, (_, idx) =>
			resampleChannel(decoded.getChannelData(idx), decoded.sampleRate, rate),
		);
		if (options.mono && channels.length > 1) {
			const mixed = new Float32Array(channels[0]!.length);
			for (const channel of channels) for (let i = 0; i < mixed.length; i += 1) mixed[i]! += channel[i]! / channels.length;
			channels = [mixed];
		}
		return new Blob([encodeWav(channels, rate)], { type: "audio/wav" });
	} finally {
		void ctx.close().catch(() => undefined);
	}
}

async function convertVideoPoster(blob: Blob, target: ConvertTarget, options: ConvertOptions): Promise<Blob> {
	const url = URL.createObjectURL(blob);
	try {
		const video = document.createElement("video");
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		video.src = url;
		await new Promise<void>((resolve, reject) => {
			video.onloadedmetadata = () => resolve();
			video.onerror = () => reject(new Error("Could not decode the video"));
		});
		// A frame a little into the clip avoids black intros; clamp for short clips.
		video.currentTime = Math.min(1, Math.max(0, (video.duration || 0) / 2));
		await new Promise<void>((resolve) => { video.onseeked = () => resolve(); });
		const canvas = document.createElement("canvas");
		canvas.width = video.videoWidth || 1280;
		canvas.height = video.videoHeight || 720;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Canvas is not available");
		ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
		return await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("Poster extraction failed"))), target.mime, options.quality ?? 0.92),
		);
	} finally {
		URL.revokeObjectURL(url);
	}
}

async function convertText(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	const ext = convertExtensionOf(name);
	const text = await blob.text();
	const stem = convertedName(name, "").replace(/\.$/, "");
	let out: string;
	if ((ext === "csv" || ext === "tsv") && target.ext === "json") out = delimitedToJson(text, ext === "tsv" ? "\t" : ",");
	else if ((ext === "csv" || ext === "tsv") && target.ext === "md") out = delimitedToMarkdownTable(text, ext === "tsv" ? "\t" : ",");
	else if ((ext === "csv" || ext === "tsv") && target.ext === "html") out = markdownToHtml(delimitedToMarkdownTable(text, ext === "tsv" ? "\t" : ","), stem);
	else if (ext === "json" && target.ext === "csv") out = jsonToDelimited(text);
	else if ((ext === "md" || ext === "markdown") && target.ext === "html") out = markdownToHtml(text, stem);
	else if ((ext === "html" || ext === "htm") && target.ext === "md") out = htmlToMarkdown(text);
	else if ((ext === "html" || ext === "htm") && target.ext === "txt") out = htmlToText(text);
	else if (target.ext === "html") out = textToHtml(text, stem);
	else out = text;
	return new Blob([out], { type: `${target.mime};charset=utf-8` });
}

/* ---------------------------------------------------------------- ffmpeg -- */

const OPUS_SAMPLE_RATES = new Set([8000, 12000, 16000, 24000, 48000]);

const AUDIO_CODEC_ARGS: Record<string, string[]> = {
	mp3: ["-c:a", "libmp3lame", "-q:a", "2"],
	m4a: ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
	aac: ["-c:a", "aac", "-b:a", "192k", "-f", "adts"],
	ogg: ["-c:a", "libvorbis", "-q:a", "5"],
	opus: ["-c:a", "libopus", "-b:a", "128k", "-vbr", "on"],
	flac: ["-c:a", "flac"],
	wav: ["-c:a", "pcm_s16le"],
};

const VIDEO_CODEC_ARGS: Record<string, string[]> = {
	// veryfast + crf 23: the single-thread WASM encoder is slow, so favour
	// finishing over squeezing the last percent of quality.
	mp4: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
	mov: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
	mkv: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k"],
	// VP8 rather than VP9: VP9 encoding single-threaded in WASM is far too
	// slow for interactive use. realtime deadline keeps it moving.
	webm: ["-c:v", "libvpx", "-b:v", "1200k", "-deadline", "realtime", "-cpu-used", "6", "-pix_fmt", "yuv420p", "-c:a", "libopus", "-b:a", "128k"],
};

/**
 * FFmpeg argument vector for one conversion (pure, unit-tested). Input and
 * output are fixed names inside the engine's in-memory filesystem; the
 * source extension is kept so the demuxer gets its usual hint.
 */
export function ffmpegArgsFor(sourceName: string, targetExt: string, options: ConvertOptions = {}): string[] {
	const sourceExt = convertExtensionOf(sourceName) || "bin";
	const input = `input.${sourceExt}`;
	const output = `output.${targetExt}`;
	const base = ["-hide_banner", "-nostdin", "-y", "-i", input];
	if (targetExt === "gif") {
		return [
			...base,
			"-t", String(FFMPEG_GIF_MAX_SECONDS),
			"-an",
			"-vf", "fps=12,scale='min(640,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
			"-loop", "0",
			output,
		];
	}
	const audio = AUDIO_CODEC_ARGS[targetExt];
	if (audio) {
		const args = [...base, "-vn", ...audio];
		if (options.mono) args.push("-ac", "1");
		if (options.sampleRate) {
			// libopus only accepts its five native rates; anything else would
			// fail encoder init, so fall back to 48 kHz instead.
			const rate = targetExt === "opus" && !OPUS_SAMPLE_RATES.has(options.sampleRate) ? 48000 : options.sampleRate;
			args.push("-ar", String(rate));
		}
		args.push(output);
		return args;
	}
	const video = VIDEO_CODEC_ARGS[targetExt];
	if (video) return [...base, "-map", "0:v:0", "-map", "0:a:0?", ...video, output];
	throw new Error(`Unsupported conversion target: ${targetExt}`);
}

type FfmpegEngine = InstanceType<(typeof import("@ffmpeg/ffmpeg"))["FFmpeg"]>;
let ffmpegEngine: Promise<FfmpegEngine> | null = null;

/**
 * Loads the FFmpeg engine once per page. The @ffmpeg/ffmpeg class, its
 * worker and the core are same-origin static assets copied at build time
 * (scripts/copy-ffmpeg-assets.mjs), so the dialog itself stays light and
 * nothing is fetched from a CDN. The class must NOT go through the
 * bundler: it constructs its worker from a runtime URL
 * (`new Worker(new URL(classWorkerURL, import.meta.url))`), which
 * Turbopack cannot resolve and fails the production build with
 * "Module not found: Can't resolve (<dynamic> | 'undefined')" — hence the
 * turbopackIgnore import of the copied module. Single-thread core: no
 * SharedArrayBuffer, hence no COOP/COEP requirement.
 */
function loadFfmpeg(): Promise<FfmpegEngine> {
	ffmpegEngine ??= (async () => {
		// @ts-expect-error -- host-served static asset, typed by the cast.
		const { FFmpeg } = await import(/* turbopackIgnore: true */ "/convert/ffmpeg/index.js") as typeof import("@ffmpeg/ffmpeg");
		const engine = new FFmpeg();
		await engine.load({
			classWorkerURL: "/convert/ffmpeg/worker.js",
			coreURL: "/convert/ffmpeg/ffmpeg-core.js",
			wasmURL: "/convert/ffmpeg/ffmpeg-core.wasm",
		});
		return engine;
	})().catch((error: unknown) => {
		// Let the next attempt retry instead of caching the failure forever.
		ffmpegEngine = null;
		throw error instanceof Error ? error : new Error("Could not load the FFmpeg engine");
	});
	return ffmpegEngine;
}

// One shared engine with fixed in-memory file names: conversions queue up
// instead of clobbering each other's input/output.
let ffmpegQueue: Promise<unknown> = Promise.resolve();

function convertWithFfmpeg(blob: Blob, name: string, target: ConvertTarget, options: ConvertOptions): Promise<Blob> {
	const run = ffmpegQueue.then(() => convertWithFfmpegNow(blob, name, target, options));
	ffmpegQueue = run.catch(() => undefined);
	return run;
}

async function convertWithFfmpegNow(blob: Blob, name: string, target: ConvertTarget, options: ConvertOptions): Promise<Blob> {
	if (blob.size > FFMPEG_MAX_INPUT_BYTES) {
		throw new Error(
			`File is too large for in-browser conversion (${Math.round(blob.size / 1024 / 1024)} MB, max ${FFMPEG_MAX_INPUT_BYTES / 1024 / 1024} MB)`,
		);
	}
	const engine = await loadFfmpeg();
	const args = ffmpegArgsFor(name, target.ext, options);
	const input = args[args.indexOf("-i") + 1]!;
	const output = args[args.length - 1]!;
	const onProgress = ({ progress }: { progress: number }) => {
		if (Number.isFinite(progress)) options.onProgress?.(Math.min(1, Math.max(0, progress)));
	};
	engine.on("progress", onProgress);
	try {
		await engine.writeFile(input, new Uint8Array(await blob.arrayBuffer()));
		const code = await engine.exec(args);
		if (code !== 0) throw new Error("FFmpeg could not convert this file");
		const data = await engine.readFile(output);
		if (typeof data === "string" || data.length === 0) throw new Error("FFmpeg produced no output");
		options.onProgress?.(1);
		// Copy out of the engine's buffer so the Blob owns its bytes.
		return new Blob([new Uint8Array(data)], { type: target.mime });
	} finally {
		engine.off("progress", onProgress);
		await engine.deleteFile(input).catch(() => undefined);
		await engine.deleteFile(output).catch(() => undefined);
	}
}

async function readArchiveEntries(blob: Blob, name: string): Promise<ArchiveEntry[]> {
	assertArchiveInputSize(blob.size);
	const kind = convertKindOf(name);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	if (kind === "zip") return readZip(bytes);
	if (kind === "tar") return readTar(bytes);
	if (kind === "tar.gz") return readTar(await gunzipBytes(bytes));
	throw new Error(`Unsupported archive format: ${kind}`);
}

async function convertArchive(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	assertArchiveInputSize(blob.size);
	const kind = convertKindOf(name);
	if (kind === "gz") {
		// Single-file gzip: hand back the decompressed payload as-is.
		const bytes = new Uint8Array(await blob.arrayBuffer());
		return new Blob([await gunzipBytes(bytes) as BlobPart], { type: "application/octet-stream" });
	}
	const entries = await readArchiveEntries(blob, name);
	if (target.ext === "txt") return new Blob([archiveListingText(entries)], { type: "text/plain;charset=utf-8" });
	if (target.ext === "json") return new Blob([archiveListingJson(entries)], { type: "application/json;charset=utf-8" });
	if (target.ext === "zip") return new Blob([await writeZip(entries) as BlobPart], { type: target.mime });
	if (target.ext === "tar") return new Blob([writeTar(entries) as BlobPart], { type: target.mime });
	if (target.ext === "tar.gz") return new Blob([await gzipBytes(writeTar(entries)) as BlobPart], { type: target.mime });
	throw new Error(`Unsupported archive target format: ${target.ext}`);
}

async function convertFont(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	if (target.ext === "woff") return new Blob([await sfntToWoff(bytes) as BlobPart], { type: target.mime });
	if (target.ext === "ttf") return new Blob([await woffToSfnt(bytes) as BlobPart], { type: target.mime });
	throw new Error(`Unsupported font target format: ${target.ext} (${name})`);
}

function ebookToHtml(book: Ebook): string {
	const chapters = book.chapters.map((chapter) => chapter.html).join("\n");
	const byline = book.author ? `<p><em>${escapeXml(book.author)}</em></p>` : "";
	return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${escapeXml(book.title)}</title><style>body{font-family:Georgia,serif;max-width:720px;margin:24px auto;padding:0 16px;line-height:1.65}</style></head>\n<body>\n<h1>${escapeXml(book.title)}</h1>\n${byline}\n${chapters}\n</body>\n</html>\n`;
}

async function convertEbook(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const book = convertExtensionOf(name) === "fb2" ? readFb2(bytes) : await readEpub(bytes);
	if (target.ext === "epub") return new Blob([await writeEpub(book) as BlobPart], { type: target.mime });
	const html = ebookToHtml(book);
	if (target.ext === "html") return new Blob([html], { type: "text/html;charset=utf-8" });
	if (target.ext === "md") return new Blob([htmlToMarkdown(html)], { type: "text/markdown;charset=utf-8" });
	if (target.ext === "txt") return new Blob([htmlToText(html)], { type: "text/plain;charset=utf-8" });
	throw new Error(`Unsupported e-book target format: ${target.ext}`);
}

/** Splits an HTML fragment into chapters at h1/h2 boundaries for EPUB output. */
function htmlFragmentToChapters(fragment: string, fallbackTitle: string): Ebook["chapters"] {
	const parts = fragment.split(/(?=<h[12][\s>])/i).map((part) => part.trim()).filter(Boolean);
	if (parts.length === 0) return [{ title: fallbackTitle, html: "<p></p>" }];
	return parts.map((html, index) => {
		const heading = /<h[12](?:\s[^>]*)?>([\s\S]*?)<\/h[12]>/i.exec(html);
		const title = heading ? heading[1]!.replace(/<[^>]+>/g, "").trim() : "";
		return { title: title || (index === 0 ? fallbackTitle : `Chapter ${index + 1}`), html };
	});
}

async function convertTextToEpub(blob: Blob, name: string): Promise<Blob> {
	const ext = convertExtensionOf(name);
	const text = await blob.text();
	const stem = convertedName(name, "").replace(/\.$/, "");
	let fragment: string;
	if (ext === "md" || ext === "markdown") {
		fragment = /<body>([\s\S]*?)<\/body>/i.exec(markdownToHtml(text, stem))?.[1] ?? "";
	} else if (ext === "html" || ext === "htm" || ext === "opendocs" || ext === "epdoc") {
		fragment = (/<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/i.exec(text)?.[1] ?? text)
			.replace(/<script[\s\S]*?<\/script>/gi, "")
			.replace(/<style[\s\S]*?<\/style>/gi, "");
	} else {
		fragment = text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)
			.map((part) => `<p>${escapeXml(part).replace(/\n/g, "<br>")}</p>`).join("\n");
	}
	const title = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/i.exec(fragment)?.[1]?.replace(/<[^>]+>/g, "").trim() || stem;
	const book: Ebook = { title, author: "", chapters: htmlFragmentToChapters(fragment, title) };
	return new Blob([await writeEpub(book) as BlobPart], { type: "application/epub+zip" });
}

/* -------------------------------------------------------------- documents -- */

const DATA_FORMAT_BY_EXT: Record<string, DataFormat> = {
	json: "json", yaml: "yaml", yml: "yaml", toml: "toml", xml: "xml", ini: "ini", cfg: "ini", conf: "ini",
};

async function blocksForDocument(blob: Blob, name: string): Promise<DocBlock[]> {
	const ext = convertExtensionOf(name);
	if (ext === "docx") return docxToBlocks(new Uint8Array(await blob.arrayBuffer()));
	if (ext === "odt") return odtToBlocks(new Uint8Array(await blob.arrayBuffer()));
	const text = await blob.text();
	switch (ext) {
		case "md": case "markdown": return markdownToBlocks(text);
		case "html": case "htm": case "opendocs": case "epdoc": return htmlToBlocks(text);
		case "rtf": return rtfToBlocks(text);
		case "tex": case "latex": return markdownToBlocks(texToMarkdown(text));
		case "org": return markdownToBlocks(orgToMarkdown(text));
		case "rst": return markdownToBlocks(rstToMarkdown(text));
		case "wiki": return markdownToBlocks(wikiToMarkdown(text));
		case "ipynb": return markdownToBlocks(ipynbToMarkdown(text));
		default: return textToBlocks(text);
	}
}

function blocksToBlob(blocks: DocBlock[], target: ConvertTarget, title: string): Blob {
	switch (target.ext) {
		case "docx": return new Blob([blocksToDocx(blocks, title) as BlobPart], { type: target.mime });
		case "odt": return new Blob([blocksToOdt(blocks, title) as BlobPart], { type: target.mime });
		case "rtf": return new Blob([blocksToRtf(blocks)], { type: `${target.mime};charset=utf-8` });
		case "html": return new Blob([blocksToHtml(blocks, title)], { type: `${target.mime};charset=utf-8` });
		case "txt": return new Blob([blocksToText(blocks)], { type: `${target.mime};charset=utf-8` });
		default: return new Blob([blocksToMarkdown(blocks)], { type: `${target.mime};charset=utf-8` });
	}
}

async function rowsForSpreadsheet(blob: Blob, name: string): Promise<string[][]> {
	const ext = convertExtensionOf(name);
	if (ext === "xlsx") return xlsxToRows(new Uint8Array(await blob.arrayBuffer()));
	if (ext === "ods") return odsToRows(new Uint8Array(await blob.arrayBuffer()));
	if (ext === "json") return parseDelimited(jsonToDelimited(await blob.text()));
	return parseDelimited(await blob.text(), ext === "tsv" ? "\t" : ",");
}

function rowsToBlob(rows: string[][], target: ConvertTarget): Blob {
	const text = (value: string) => new Blob([value], { type: `${target.mime};charset=utf-8` });
	switch (target.ext) {
		case "xlsx": return new Blob([rowsToXlsx(rows) as BlobPart], { type: target.mime });
		case "ods": return new Blob([rowsToOds(rows) as BlobPart], { type: target.mime });
		case "csv": return text(serializeDelimited(rows, ","));
		case "tsv": return text(serializeDelimited(rows, "\t"));
		case "json": return text(delimitedToJson(serializeDelimited(rows, ","), ","));
		case "yaml": return text(convertDataFormat(delimitedToJson(serializeDelimited(rows, ","), ","), "json", "yaml"));
		case "md": return text(delimitedToMarkdownTable(serializeDelimited(rows, ","), ","));
		case "html": return text(markdownToHtml(delimitedToMarkdownTable(serializeDelimited(rows, ","), ","), "Table"));
		default: return text(serializeDelimited(rows, "\t"));
	}
}

const DOCUMENT_EXTS = new Set([
	"docx", "odt", "rtf", "md", "markdown", "html", "htm", "tex", "latex", "org", "rst", "wiki", "ipynb",
	"opendocs", "epdoc",
]);
const SPREADSHEET_EXTS = new Set(["csv", "tsv", "xlsx", "ods"]);

async function convertDocument(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	const ext = convertExtensionOf(name);
	if ((ext === "opensheets" || ext === "epsheet") && target.ext === "xlsx") {
		const bytes = createXlsxFromWorkbookJson(await blob.text());
		return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: target.mime });
	}
	const stem = convertedName(name, "").replace(/\.$/, "");
	if (ext === "ipynb" && target.ext === "py") {
		return new Blob([ipynbToPython(await blob.text())], { type: `${target.mime};charset=utf-8` });
	}
	if (ext === "json" && target.ext === "csv") {
		return new Blob([jsonToDelimited(await blob.text())], { type: `${target.mime};charset=utf-8` });
	}
	if (ext === "json" && target.ext === "txt") {
		return new Blob([`${JSON.stringify(JSON.parse(await blob.text()) as unknown, null, 2)}\n`], { type: `${target.mime};charset=utf-8` });
	}
	if (SPREADSHEET_EXTS.has(ext) || (ext === "json" && target.ext === "xlsx")) {
		return rowsToBlob(await rowsForSpreadsheet(blob, name), target);
	}
	const dataFrom = DATA_FORMAT_BY_EXT[ext];
	const dataTo = DATA_FORMAT_BY_EXT[target.ext];
	if (dataFrom && dataTo) {
		return new Blob([convertDataFormat(await blob.text(), dataFrom, dataTo)], { type: `${target.mime};charset=utf-8` });
	}
	if (DOCUMENT_EXTS.has(ext) || TEXT_EXTS.has(ext)) {
		// Keep the original text->markdown/html behaviour for plain text files:
		// the block model would also work, but verbatim text is less surprising.
		if ((ext === "txt" || ext === "log") && target.ext === "md") {
			return new Blob([await blob.text()], { type: `${target.mime};charset=utf-8` });
		}
		return blocksToBlob(await blocksForDocument(blob, name), target, stem);
	}
	return convertText(blob, name, target);
}

async function convertViaServer(blob: Blob, name: string, target: ConvertTarget): Promise<Blob> {
	const form = new FormData();
	form.append("file", new File([blob], name, { type: blob.type || "application/octet-stream" }));
	form.append("target", target.ext);
	const response = await authFetch("/api/drive/convert", { method: "POST", body: form });
	if (!response.ok) {
		const data = (await response.json().catch(() => null)) as { error?: string } | null;
		throw new Error(data?.error ?? `Conversion failed (${response.status})`);
	}
	return response.blob();
}

/** Converts one file's bytes. Throws with a user-readable message on failure. */
export async function convertDriveFile(blob: Blob, name: string, target: ConvertTarget, options: ConvertOptions = {}): Promise<Blob> {
	if (target.server) return convertViaServer(blob, name, target);
	const ext = convertExtensionOf(name);
	const isAudio = AUDIO_EXTS.has(ext) || blob.type.startsWith("audio/");
	const isVideo = !isAudio && (VIDEO_EXTS.has(ext) || blob.type.startsWith("video/"));
	if (isAudio && target.ext === "wav") {
		// WebAudio first: no 31 MB engine download for the common case. It
		// cannot decode WMA/AMR (and AIFF outside Safari), so fall through
		// to FFmpeg when decoding fails.
		try {
			return await convertAudio(blob, options);
		} catch {
			return convertWithFfmpeg(blob, name, target, options);
		}
	}
	if ((isAudio || isVideo) && target.ffmpeg) return convertWithFfmpeg(blob, name, target, options);
	if (isVideo) return convertVideoPoster(blob, target, options);
	const kind = convertKindOf(name);
	if (kind === "zip" || kind === "tar" || kind === "tar.gz" || kind === "gz") return convertArchive(blob, name, target);
	if (FONT_EXTS.has(ext)) return convertFont(blob, name, target);
	if (ext === "epub" || ext === "fb2") return convertEbook(blob, name, target);
	if (target.ext === "epub") return convertTextToEpub(blob, name);
	if (target.ext === "gz") {
		assertArchiveInputSize(blob.size);
		return new Blob([await gzipBytes(new Uint8Array(await blob.arrayBuffer())) as BlobPart], { type: target.mime });
	}
	if (IMAGE_EXTS.has(ext) || ext === "svg" || blob.type.startsWith("image/")) return convertImage(blob, name, target, options);
	return convertDocument(blob, name, target);
}
