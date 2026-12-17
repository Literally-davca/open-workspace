import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";

/**
 * Local file conversion, in the spirit of VERT (https://github.com/VERT-sh/VERT,
 * AGPL-3.0 — the same licence as Open Workspace). No VERT code is copied: this
 * is an original implementation on browser primitives (canvas, WebAudio) plus
 * the existing Gotenberg route for office -> PDF, so files never leave the
 * device except for that already-configured document converter.
 */

export type ConvertTarget = {
	ext: string;
	mime: string;
	/** i18n key suffix under drive.convert.* for a human label, if any. */
	labelKey?: string;
	/** Conversion runs on the server converter (Gotenberg) instead of locally. */
	server?: boolean;
};

export type ConvertOptions = {
	/** 0..1 for lossy image formats. */
	quality?: number;
	/** Longest edge in px for images; 0/undefined keeps the original size. */
	maxDimension?: number;
	/** Rotate image by this many degrees (multiple of 90). */
	rotate?: number;
	grayscale?: boolean;
	/** Output sample rate for WAV; undefined keeps the decoded rate. */
	sampleRate?: number;
	mono?: boolean;
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "ico"]);
const AUDIO_EXTS = new Set(["wav", "mp3", "ogg", "oga", "m4a", "aac", "flac", "opus", "webm", "aiff", "aif"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "avi", "m4v"]);
const OFFICE_EXTS = new Set(["doc", "docx", "odt", "rtf", "xls", "xlsx", "ods", "ppt", "pptx", "odp"]);
const TEXT_EXTS = new Set(["txt", "md", "markdown", "html", "htm", "csv", "tsv", "json", "xml", "log"]);

export function convertExtensionOf(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

export function convertedName(name: string, ext: string): string {
	const dot = name.lastIndexOf(".");
	const stem = (dot > 0 ? name.slice(0, dot) : name) || "file";
	return `${stem}.${ext}`;
}

/** Target formats offered for a file, or [] when nothing sensible applies. */
export function convertTargetsFor(name: string, contentType = ""): ConvertTarget[] {
	const ext = convertExtensionOf(name);
	const mime = contentType.toLowerCase();
	const image: ConvertTarget[] = [
		{ ext: "png", mime: "image/png" },
		{ ext: "jpg", mime: "image/jpeg" },
		{ ext: "webp", mime: "image/webp" },
	];
	if (ext === "svg" || mime === "image/svg+xml") return image;
	if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) {
		return [...image.filter((target) => target.ext !== ext && !(ext === "jpeg" && target.ext === "jpg")), { ext: "svg", mime: "image/svg+xml", labelKey: "svgWrap" }];
	}
	if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) {
		return ext === "wav" ? [{ ext: "wav", mime: "audio/wav", labelKey: "wavResample" }] : [{ ext: "wav", mime: "audio/wav" }];
	}
	if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) {
		return [
			{ ext: "png", mime: "image/png", labelKey: "videoPoster" },
			{ ext: "jpg", mime: "image/jpeg", labelKey: "videoPoster" },
		];
	}
	if (OFFICE_EXTS.has(ext)) return [{ ext: "pdf", mime: "application/pdf", server: true }];
	if (ext === "csv" || ext === "tsv") {
		return [
			{ ext: "json", mime: "application/json" },
			{ ext: "md", mime: "text/markdown" },
			{ ext: "html", mime: "text/html" },
			{ ext: "txt", mime: "text/plain" },
			{ ext: "pdf", mime: "application/pdf", server: true },
		];
	}
	if (ext === "json") return [{ ext: "csv", mime: "text/csv" }, { ext: "txt", mime: "text/plain" }];
	if (ext === "md" || ext === "markdown") {
		return [
			{ ext: "html", mime: "text/html" },
			{ ext: "txt", mime: "text/plain" },
			{ ext: "pdf", mime: "application/pdf", server: true },
		];
	}
	if (ext === "html" || ext === "htm") {
		return [
			{ ext: "md", mime: "text/markdown" },
			{ ext: "txt", mime: "text/plain" },
			{ ext: "pdf", mime: "application/pdf", server: true },
		];
	}
	if (TEXT_EXTS.has(ext) || mime.startsWith("text/")) {
		return [
			{ ext: "md", mime: "text/markdown" },
			{ ext: "html", mime: "text/html" },
			{ ext: "pdf", mime: "application/pdf", server: true },
		].filter((target) => target.ext !== ext);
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
	return html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function htmlToMarkdown(html: string): string {
	if (typeof DOMParser === "undefined") return htmlToText(html);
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

async function convertImage(blob: Blob, target: ConvertTarget, options: ConvertOptions): Promise<Blob> {
	if (target.ext === "svg") {
		// Raster -> SVG can only wrap the bitmap; say so in the UI label.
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
	const bitmap = await createImageBitmap(blob);
	try {
		const rotate = ((options.rotate ?? 0) % 360 + 360) % 360;
		const swap = rotate === 90 || rotate === 270;
		let width = swap ? bitmap.height : bitmap.width;
		let height = swap ? bitmap.width : bitmap.height;
		const max = options.maxDimension ?? 0;
		if (max > 0 && Math.max(width, height) > max) {
			const scale = max / Math.max(width, height);
			width = Math.max(1, Math.round(width * scale));
			height = Math.max(1, Math.round(height * scale));
		}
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
		ctx.drawImage(bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
		return await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("Image conversion failed"))), target.mime, options.quality ?? 0.92),
		);
	} finally {
		bitmap.close();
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

async function convertViaServer(blob: Blob, name: string): Promise<Blob> {
	const form = new FormData();
	form.append("file", new File([blob], name, { type: blob.type || "application/octet-stream" }));
	const response = await authFetch("/api/drive/convert", { method: "POST", body: form });
	if (!response.ok) {
		const data = (await response.json().catch(() => null)) as { error?: string } | null;
		throw new Error(data?.error ?? `Conversion failed (${response.status})`);
	}
	return response.blob();
}

/** Converts one file's bytes. Throws with a user-readable message on failure. */
export async function convertDriveFile(blob: Blob, name: string, target: ConvertTarget, options: ConvertOptions = {}): Promise<Blob> {
	if (target.server) return convertViaServer(blob, name);
	const ext = convertExtensionOf(name);
	if (AUDIO_EXTS.has(ext) || blob.type.startsWith("audio/")) return convertAudio(blob, options);
	if (VIDEO_EXTS.has(ext) || blob.type.startsWith("video/")) return convertVideoPoster(blob, target, options);
	if (IMAGE_EXTS.has(ext) || ext === "svg" || blob.type.startsWith("image/")) return convertImage(blob, target, options);
	return convertText(blob, name, target);
}
