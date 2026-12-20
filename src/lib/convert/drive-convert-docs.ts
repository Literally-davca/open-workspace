/**
 * Pandoc-like document conversion, locally in the browser: a small block
 * model (headings, paragraphs, lists, code, quotes, tables) with parsers for
 * Markdown / HTML / plain text / RTF / LaTeX / Org / reStructuredText /
 * MediaWiki / Jupyter notebooks / DOCX / ODT and writers for Markdown / HTML /
 * plain text / RTF / DOCX / ODT. Original implementation on browser
 * primitives (stored-zip writer, DecompressionStream for reading OOXML/ODF);
 * no Pandoc or VERT code is used. Formatting beyond the block model (images,
 * footnotes, page layout, tracked changes) is intentionally dropped.
 */

export type DocInline = {
	text: string;
	bold?: boolean;
	italic?: boolean;
	strike?: boolean;
	code?: boolean;
	link?: string;
};

export type DocBlock =
	| { kind: "heading"; level: number; inlines: DocInline[] }
	| { kind: "paragraph"; inlines: DocInline[] }
	| { kind: "list"; ordered: boolean; items: DocInline[][] }
	| { kind: "code"; text: string }
	| { kind: "quote"; inlines: DocInline[] }
	| { kind: "table"; rows: string[][] }
	| { kind: "hr" };

const MAX_ZIP_ENTRIES = 4096;
const MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;

export function escapeXml(value: string): string {
	return value
		// eslint-disable-next-line no-control-regex -- stripping XML-invalid control characters is the point
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

export function decodeEntities(value: string): string {
	return value
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
		.replace(/&nbsp;/g, "\u00A0")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

/* ------------------------------------------------------------------- zip -- */

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		crc ^= bytes[i]!;
		for (let j = 0; j < 8; j += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** Stored (uncompressed) zip; valid for OOXML/ODF/XLSX, just larger. */
export function buildStoredZip(entries: { name: string; data: Uint8Array | string }[]): Uint8Array {
	const encoder = new TextEncoder();
	const localParts: Uint8Array[] = [];
	const centralParts: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const nameBytes = encoder.encode(entry.name);
		const data = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
		const crc = crc32(data);
		const local = new Uint8Array(30 + nameBytes.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(4, 20, true);
		lv.setUint16(6, 0x0800, true); // UTF-8 names
		lv.setUint32(14, crc, true);
		lv.setUint32(18, data.length, true);
		lv.setUint32(22, data.length, true);
		lv.setUint16(26, nameBytes.length, true);
		local.set(nameBytes, 30);
		localParts.push(local, data);
		const central = new Uint8Array(46 + nameBytes.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(4, 20, true);
		cv.setUint16(6, 20, true);
		cv.setUint16(8, 0x0800, true);
		cv.setUint32(16, crc, true);
		cv.setUint32(20, data.length, true);
		cv.setUint32(24, data.length, true);
		cv.setUint16(28, nameBytes.length, true);
		cv.setUint32(42, offset, true);
		central.set(nameBytes, 46);
		centralParts.push(central);
		offset += local.length + data.length;
	}
	const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
	const eocd = new Uint8Array(22);
	const ev = new DataView(eocd.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, entries.length, true);
	ev.setUint16(10, entries.length, true);
	ev.setUint32(12, centralSize, true);
	ev.setUint32(16, offset, true);
	const out = new Uint8Array(offset + centralSize + eocd.length);
	let pos = 0;
	for (const part of [...localParts, ...centralParts, eocd]) {
		out.set(part, pos);
		pos += part.length;
	}
	return out;
}

async function inflateRaw(data: Uint8Array, expectedSize: number): Promise<Uint8Array> {
	if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot unzip documents");
	const stream = new Blob([data as BlobPart]).stream().pipeThrough(
		new DecompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>,
	);
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.length;
		if (total > expectedSize || total > MAX_ZIP_ENTRY_BYTES) throw new Error("Document entry is larger than its header says");
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let pos = 0;
	for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
	return out;
}

/** Reads the named entries of a zip held in memory (stored or deflated). */
export async function readZipEntries(bytes: Uint8Array, wanted?: (name: string) => boolean): Promise<Map<string, Uint8Array>> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let eocd = -1;
	for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i -= 1) {
		if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
	}
	if (eocd === -1) throw new Error("Not a zip-based document (docx/odt/xlsx/ods expected)");
	const count = view.getUint16(eocd + 10, true);
	if (count > MAX_ZIP_ENTRIES) throw new Error("Document has too many parts");
	let offset = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const out = new Map<string, Uint8Array>();
	for (let index = 0; index < count; index += 1) {
		if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new Error("Corrupt document directory");
		const method = view.getUint16(offset + 10, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const size = view.getUint32(offset + 24, true);
		const nameLength = view.getUint16(offset + 28, true);
		const extraLength = view.getUint16(offset + 30, true);
		const commentLength = view.getUint16(offset + 32, true);
		const localOffset = view.getUint32(offset + 42, true);
		const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
		offset += 46 + nameLength + extraLength + commentLength;
		if (wanted && !wanted(name)) continue;
		if (size > MAX_ZIP_ENTRY_BYTES) throw new Error(`Document part ${name} is too large`);
		if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("Corrupt document entry");
		const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
		const raw = bytes.subarray(start, start + compressedSize);
		if (method === 0) out.set(name, raw.slice());
		else if (method === 8) out.set(name, await inflateRaw(raw, size));
		else throw new Error(`Document part ${name} uses unsupported compression`);
	}
	return out;
}

export async function readZipTextEntries(bytes: Uint8Array, wanted?: (name: string) => boolean): Promise<Map<string, string>> {
	const entries = await readZipEntries(bytes, wanted);
	const decoder = new TextDecoder();
	return new Map([...entries].map(([name, data]) => [name, decoder.decode(data)]));
}

/* -------------------------------------------------------------- XML tree -- */

export type XmlNode = {
	tag: string;
	attrs: Record<string, string>;
	children: (XmlNode | string)[];
};

export function parseXmlTree(xml: string): XmlNode {
	const root: XmlNode = { tag: "#root", attrs: {}, children: [] };
	const stack: XmlNode[] = [root];
	let i = 0;
	const pushText = (text: string) => { if (text) stack[stack.length - 1]!.children.push(decodeEntities(text)); };
	while (i < xml.length) {
		const lt = xml.indexOf("<", i);
		if (lt === -1) { pushText(xml.slice(i)); break; }
		pushText(xml.slice(i, lt));
		if (xml.startsWith("<!--", lt)) {
			const end = xml.indexOf("-->", lt + 4);
			i = end === -1 ? xml.length : end + 3;
		} else if (xml.startsWith("<![CDATA[", lt)) {
			const end = xml.indexOf("]]>", lt + 9);
			const text = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
			if (text) stack[stack.length - 1]!.children.push(text);
			i = end === -1 ? xml.length : end + 3;
		} else if (xml.startsWith("<?", lt) || xml.startsWith("<!", lt)) {
			const end = xml.indexOf(">", lt + 2);
			i = end === -1 ? xml.length : end + 1;
		} else if (xml.startsWith("</", lt)) {
			const end = xml.indexOf(">", lt + 2);
			if (stack.length > 1) stack.pop();
			i = end === -1 ? xml.length : end + 1;
		} else {
			const end = xml.indexOf(">", lt + 1);
			if (end === -1) break;
			let inside = xml.slice(lt + 1, end);
			const selfClosing = inside.endsWith("/");
			if (selfClosing) inside = inside.slice(0, -1);
			const space = inside.search(/\s/);
			const tag = space === -1 ? inside : inside.slice(0, space);
			const attrs: Record<string, string> = {};
			if (space !== -1) {
				for (const match of inside.slice(space).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
					attrs[match[1]!] = decodeEntities(match[2] ?? match[3] ?? "");
				}
			}
			const node: XmlNode = { tag, attrs, children: [] };
			stack[stack.length - 1]!.children.push(node);
			// HTML void elements are rarely written self-closing.
			if (!selfClosing && !["br", "hr", "img", "meta", "link", "input", "col"].includes(tag.toLowerCase())) stack.push(node);
			i = end + 1;
		}
	}
	const first = root.children.find((child): child is XmlNode => typeof child !== "string");
	return first ?? root;
}

export function xmlChildren(node: XmlNode, tag?: string): XmlNode[] {
	return node.children.filter((child): child is XmlNode => typeof child !== "string" && (tag === undefined || child.tag === tag));
}

export function xmlText(node: XmlNode): string {
	return node.children.map((child) => (typeof child === "string" ? child : xmlText(child))).join("");
}

export function xmlFind(node: XmlNode, tag: string): XmlNode | undefined {
	if (node.tag === tag) return node;
	for (const child of xmlChildren(node)) {
		const found = xmlFind(child, tag);
		if (found) return found;
	}
	return undefined;
}

/* ------------------------------------------------------------ inline md -- */

export function parseMarkdownInlines(text: string): DocInline[] {
	const out: DocInline[] = [];
	const pattern = /(\*\*|__)(.+?)\1|~~(.+?)~~|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|!\[([^\]]*)\]\(([^)\s]+)\)|(\*|_)([^*_]+?)\9/g;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		if (match.index > last) out.push({ text: text.slice(last, match.index) });
		if (match[2] !== undefined) out.push(...parseMarkdownInlines(match[2]).map((part) => ({ ...part, bold: true })));
		else if (match[3] !== undefined) out.push({ text: match[3], strike: true });
		else if (match[4] !== undefined) out.push({ text: match[4], code: true });
		else if (match[5] !== undefined) out.push({ text: match[5], link: match[6] });
		else if (match[8] !== undefined) out.push({ text: match[7] || "image", link: match[8] });
		else if (match[10] !== undefined) out.push({ text: match[10], italic: true });
		last = match.index + match[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.filter((part) => part.text !== "");
}

export function inlinesToText(inlines: DocInline[]): string {
	return inlines.map((part) => part.text).join("");
}

function mergeInlines(inlines: DocInline[]): DocInline[] {
	const out: DocInline[] = [];
	for (const part of inlines) {
		if (!part.text) continue;
		const prev = out[out.length - 1];
		if (prev && prev.bold === part.bold && prev.italic === part.italic && prev.strike === part.strike && prev.code === part.code && prev.link === part.link) {
			prev.text += part.text;
		} else out.push({ ...part });
	}
	return out;
}

/* ---------------------------------------------------------------- parsers -- */

export function markdownToBlocks(markdown: string): DocBlock[] {
	const blocks: DocBlock[] = [];
	const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
	let paragraph: string[] = [];
	let list: { ordered: boolean; items: DocInline[][] } | null = null;
	let code: string[] | null = null;
	const flushParagraph = () => {
		if (paragraph.length) blocks.push({ kind: "paragraph", inlines: parseMarkdownInlines(paragraph.join(" ").trim()) });
		paragraph = [];
	};
	const flushList = () => { if (list) { blocks.push({ kind: "list", ...list }); list = null; } };
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]!;
		if (code) {
			if (/^\s*```/.test(line)) { blocks.push({ kind: "code", text: code.join("\n") }); code = null; }
			else code.push(line);
			continue;
		}
		if (/^\s*```/.test(line)) { flushParagraph(); flushList(); code = []; continue; }
		const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		const setext = i + 1 < lines.length && line.trim() && /^(=+|-+)\s*$/.test(lines[i + 1]!) && !/^\s*[-*+]\s/.test(line);
		if (heading) {
			flushParagraph(); flushList();
			blocks.push({ kind: "heading", level: heading[1]!.length, inlines: parseMarkdownInlines(heading[2]!) });
		} else if (setext && paragraph.length === 0) {
			flushList();
			blocks.push({ kind: "heading", level: lines[i + 1]!.trim().startsWith("=") ? 1 : 2, inlines: parseMarkdownInlines(line.trim()) });
			i += 1;
		} else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
			flushParagraph(); flushList(); blocks.push({ kind: "hr" });
		} else if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
			flushParagraph(); flushList();
			const splitRow = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim().replace(/\\\|/g, "|"));
			const rows = [splitRow(line)];
			i += 2;
			while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) { rows.push(splitRow(lines[i]!)); i += 1; }
			i -= 1;
			blocks.push({ kind: "table", rows });
		} else if (/^\s*>\s?/.test(line)) {
			flushParagraph(); flushList();
			const quote = [line.replace(/^\s*>\s?/, "")];
			while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1]!)) { i += 1; quote.push(lines[i]!.replace(/^\s*>\s?/, "")); }
			blocks.push({ kind: "quote", inlines: parseMarkdownInlines(quote.join(" ").trim()) });
		} else {
			const bullet = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
			const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
			if (bullet || numbered) {
				flushParagraph();
				const ordered = Boolean(numbered);
				if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; }
				list.items.push(parseMarkdownInlines((bullet ?? numbered)![1]!));
			} else if (!line.trim()) {
				flushParagraph(); flushList();
			} else {
				flushList();
				paragraph.push(line.trim());
			}
		}
	}
	if (code) blocks.push({ kind: "code", text: code.join("\n") });
	flushParagraph(); flushList();
	return blocks;
}

export function textToBlocks(text: string): DocBlock[] {
	return text.replace(/^\uFEFF/, "").split(/\n{2,}/)
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => ({ kind: "paragraph" as const, inlines: [{ text: part.replace(/\n/g, " ") }] }));
}

/** Minimal HTML tree parser (no DOM needed, so it also runs in tests/workers). */
export function htmlToBlocks(html: string): DocBlock[] {
	const cleaned = html
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, "");
	const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(cleaned);
	const root = parseXmlTree(`<root>${bodyMatch ? bodyMatch[1] : cleaned}</root>`);
	const blocks: DocBlock[] = [];
	const inlineOf = (node: XmlNode | string, style: Partial<DocInline> = {}): DocInline[] => {
		if (typeof node === "string") return [{ text: node.replace(/\s+/g, " "), ...style }];
		const tag = node.tag.toLowerCase();
		if (tag === "br") return [{ text: "\n", ...style }];
		if (tag === "img") return node.attrs.src ? [{ text: node.attrs.alt || "image", link: node.attrs.src, ...style }] : [];
		const next = { ...style };
		if (tag === "strong" || tag === "b") next.bold = true;
		if (tag === "em" || tag === "i") next.italic = true;
		if (tag === "s" || tag === "del" || tag === "strike") next.strike = true;
		if (tag === "code") next.code = true;
		if (tag === "a" && node.attrs.href) next.link = node.attrs.href;
		return node.children.flatMap((child) => inlineOf(child, next));
	};
	const trimInlines = (inlines: DocInline[]) => {
		const merged = mergeInlines(inlines);
		if (merged[0]) merged[0] = { ...merged[0], text: merged[0].text.replace(/^\s+/, "") };
		const lastPart = merged[merged.length - 1];
		if (lastPart) merged[merged.length - 1] = { ...lastPart, text: lastPart.text.replace(/\s+$/, "") };
		return merged.filter((part) => part.text !== "");
	};
	const walk = (node: XmlNode) => {
		for (const child of node.children) {
			if (typeof child === "string") {
				if (child.trim()) blocks.push({ kind: "paragraph", inlines: trimInlines(inlineOf(child)) });
				continue;
			}
			const tag = child.tag.toLowerCase();
			if (/^h[1-6]$/.test(tag)) blocks.push({ kind: "heading", level: Number(tag[1]), inlines: trimInlines(inlineOf(child)) });
			else if (tag === "p") { const inlines = trimInlines(inlineOf(child)); if (inlines.length) blocks.push({ kind: "paragraph", inlines }); }
			else if (tag === "pre") blocks.push({ kind: "code", text: xmlText(child).replace(/\n$/, "") });
			else if (tag === "blockquote") blocks.push({ kind: "quote", inlines: trimInlines(inlineOf(child)) });
			else if (tag === "hr") blocks.push({ kind: "hr" });
			else if (tag === "ul" || tag === "ol") {
				const items = xmlChildren(child).filter((li) => li.tag.toLowerCase() === "li")
					.map((li) => trimInlines(li.children.flatMap((part) => (typeof part !== "string" && ["ul", "ol"].includes(part.tag.toLowerCase()) ? [] : inlineOf(part)))));
				if (items.length) blocks.push({ kind: "list", ordered: tag === "ol", items });
				// Nested lists are flattened into following list blocks.
				for (const li of xmlChildren(child)) for (const sub of xmlChildren(li)) if (["ul", "ol"].includes(sub.tag.toLowerCase())) walk({ tag: "root", attrs: {}, children: [sub] });
			} else if (tag === "table") {
				const rows: string[][] = [];
				const collect = (node2: XmlNode) => {
					for (const part of xmlChildren(node2)) {
						if (part.tag.toLowerCase() === "tr") rows.push(xmlChildren(part).map((cell) => inlinesToText(trimInlines(inlineOf(cell)))));
						else collect(part);
					}
				};
				collect(child);
				if (rows.length) blocks.push({ kind: "table", rows });
			} else walk(child);
		}
	};
	walk(root);
	return blocks;
}

/* -------------------------------------------------------------------- RTF -- */

const RTF_SKIP_DESTINATIONS = new Set([
	"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer",
	"footnote", "annotation", "themedata", "colorschememapping", "datastore", "generator",
	"filetbl", "revtbl", "rsidtbl", "mmathPr", "wgrffmtfilter", "latentstyles", "listtable",
	"listoverridetable", "pgptbl", "fldinst",
]);

export function rtfToBlocks(rtf: string): DocBlock[] {
	type State = { bold: boolean; italic: boolean; strike: boolean; skip: boolean; uc: number; fontSize: number; link?: string };
	const blocks: DocBlock[] = [];
	let state: State = { bold: false, italic: false, strike: false, skip: false, uc: 1, fontSize: 0 };
	const stack: State[] = [];
	let inlines: DocInline[] = [];
	let paragraphFontSize = 0;
	let skipChars = 0;
	let pendingLink: string | undefined;
	const flush = () => {
		const merged = mergeInlines(inlines);
		inlines = [];
		const text = inlinesToText(merged).trim();
		const size = paragraphFontSize;
		paragraphFontSize = 0;
		if (!text) return;
		const bullet = /^[•·-]\s+/.exec(text);
		const numbered = /^\d+[.)]\s+/.exec(text);
		const headingInlines = merged.map((part) => ({ ...part, bold: undefined }));
		if (size >= 34) blocks.push({ kind: "heading", level: 1, inlines: headingInlines });
		else if (size >= 30) blocks.push({ kind: "heading", level: 2, inlines: headingInlines });
		else if (size >= 27) blocks.push({ kind: "heading", level: 3, inlines: headingInlines });
		else if (bullet || numbered) {
			const strip = (bullet ?? numbered)![0].length;
			let rest = strip;
			const items = merged.map((part) => {
				if (rest <= 0) return part;
				const cut = Math.min(rest, part.text.length);
				rest -= cut;
				return { ...part, text: part.text.slice(cut) };
			}).filter((part) => part.text);
			const prev = blocks[blocks.length - 1];
			if (prev?.kind === "list" && prev.ordered === Boolean(numbered)) prev.items.push(items);
			else blocks.push({ kind: "list", ordered: Boolean(numbered), items: [items] });
		} else blocks.push({ kind: "paragraph", inlines: merged });
	};
	const pushText = (text: string) => {
		if (state.skip || !text) return;
		if (!paragraphFontSize && state.fontSize) paragraphFontSize = state.fontSize;
		inlines.push({ text, bold: state.bold || undefined, italic: state.italic || undefined, strike: state.strike || undefined, link: state.link });
	};
	let i = 0;
	while (i < rtf.length) {
		const ch = rtf[i]!;
		if (ch === "{") { stack.push({ ...state }); i += 1; continue; }
		if (ch === "}") { state = stack.pop() ?? state; i += 1; continue; }
		if (ch === "\\") {
			const rest = rtf.slice(i + 1);
			const symbol = /^([\\{}~_-])/.exec(rest);
			if (symbol) {
				if (!state.skip) pushText(symbol[1] === "~" ? "\u00A0" : symbol[1] === "_" ? "-" : symbol[1] === "-" ? "" : symbol[1]!);
				i += 2;
				continue;
			}
			const hex = /^'([0-9a-fA-F]{2})/.exec(rest);
			if (hex) {
				if (skipChars > 0) skipChars -= 1;
				else pushText(String.fromCharCode(parseInt(hex[1]!, 16)));
				i += 4;
				continue;
			}
			if (rest.startsWith("*")) {
				// Ignorable destination: skip the whole group unless it is a hyperlink field.
				const dest = /^\*\\([a-zA-Z]+)/.exec(rest);
				if (dest?.[1] === "fldinst") {
					const href = /HYPERLINK\s+"([^"]+)"/.exec(rtf.slice(i, i + 512));
					if (href) pendingLink = href[1];
				} else if (dest) state.skip = true;
				i += 2;
				continue;
			}
			const control = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rest);
			if (!control) { i += 1; continue; }
			const word = control[1]!;
			const param = control[2] === undefined ? undefined : Number(control[2]);
			i += 1 + control[0].length;
			if (RTF_SKIP_DESTINATIONS.has(word)) { state.skip = true; continue; }
			if (state.skip) continue;
			switch (word) {
				case "par": case "sect": flush(); break;
				case "pard": state.bold = false; state.italic = false; state.strike = false; state.fontSize = 0; break;
				case "line": pushText("\n"); break;
				case "tab": pushText("\t"); break;
				case "b": state.bold = param !== 0; break;
				case "i": state.italic = param !== 0; break;
				case "strike": state.strike = param !== 0; break;
				case "fs": state.fontSize = param ?? 0; if (inlines.length === 0) paragraphFontSize = state.fontSize; break;
				case "uc": state.uc = param ?? 1; break;
				case "u": {
					const code = (param ?? 0) < 0 ? (param ?? 0) + 65536 : (param ?? 0);
					pushText(String.fromCharCode(code));
					skipChars = state.uc;
					break;
				}
				case "emdash": pushText("—"); break;
				case "endash": pushText("–"); break;
				case "lquote": pushText("‘"); break;
				case "rquote": pushText("’"); break;
				case "ldblquote": pushText("“"); break;
				case "rdblquote": pushText("”"); break;
				case "bullet": pushText("• "); break;
				case "fldrslt": state.link = pendingLink; break;
				default: break;
			}
			continue;
		}
		if (ch === "\r" || ch === "\n") { i += 1; continue; }
		if (skipChars > 0) { skipChars -= 1; i += 1; continue; }
		pushText(ch);
		i += 1;
	}
	flush();
	return blocks;
}

/* ------------------------------------------------- markup -> markdown --- */

/** Converts a LaTeX body to Markdown (subset: sections, lists, emphasis, links, verbatim). */
export function texToMarkdown(tex: string): string {
	let src = tex.replace(/^\uFEFF/, "");
	const begin = src.indexOf("\\begin{document}");
	if (begin !== -1) src = src.slice(begin + "\\begin{document}".length);
	const end = src.indexOf("\\end{document}");
	if (end !== -1) src = src.slice(0, end);
	src = src.replace(/(^|[^\\])%.*$/gm, "$1");
	const verbatim: string[] = [];
	src = src.replace(/\\begin\{(verbatim|lstlisting|minted)\}(?:\[[^\]]*\])?(?:\{[^}]*\})?([\s\S]*?)\\end\{\1\}/g, (_, _env, body: string) => {
		verbatim.push(body.replace(/^\n/, ""));
		return `\n\n\u0001${verbatim.length - 1}\u0001\n\n`; // placeholder, restored below
	});
	const unwrap = (input: string): string => {
		let out = input;
		for (let pass = 0; pass < 8; pass += 1) {
			const next = out
				.replace(/\\href\{([^{}]*)\}\{([^{}]*)\}/g, "[$2]($1)")
				.replace(/\\url\{([^{}]*)\}/g, "<$1>")
				.replace(/\\(?:textbf|bfseries)\{([^{}]*)\}/g, "**$1**")
				.replace(/\\(?:textit|emph|textsl)\{([^{}]*)\}/g, "*$1*")
				.replace(/\\texttt\{([^{}]*)\}/g, "`$1`")
				.replace(/\\(?:section|subsection|subsubsection|paragraph|chapter|part)\*?\{([^{}]*)\}/g, (_, title: string, offset: number, whole: string) => {
					const cmd = /\\(section|subsection|subsubsection|paragraph|chapter|part)/.exec(whole.slice(Math.max(0, offset - 16), offset + 16))?.[1] ?? "section";
					const level = cmd === "part" || cmd === "chapter" ? 1 : cmd === "section" ? 2 : cmd === "subsection" ? 3 : 4;
					return `\n\n${"#".repeat(level)} ${title}\n\n`;
				})
				.replace(/\\title\{([^{}]*)\}/g, "\n\n# $1\n\n")
				.replace(/\\(?:author|date|maketitle|tableofcontents|label|ref|cite|footnote|includegraphics)(?:\[[^\]]*\])?(?:\{[^{}]*\})?/g, "")
				.replace(/\\item(?:\[[^\]]*\])?\s*/g, "\n- ")
				.replace(/\\begin\{(?:itemize|enumerate|description|quote|abstract|center|flushleft|flushright)\}|\\end\{(?:itemize|enumerate|description|quote|abstract|center|flushleft|flushright)\}/g, "\n\n")
				.replace(/\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?/g, "\n\n")
				.replace(/\\\\(?:\[[^\]]*\])?/g, "\n")
				.replace(/\\([%&#_${}])/g, "$1")
				.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?\{([^{}]*)\}/g, "$1")
				.replace(/\\[a-zA-Z]+\*?/g, "")
				.replace(/[{}]/g, "")
				.replace(/~/g, " ")
				.replace(/\$\$?([^$]+)\$\$?/g, "`$1`");
			if (next === out) break;
			out = next;
		}
		return out;
	};
	// Ordered lists: enumerate items were emitted as bullets; renumber per block is
	// left to the reader (documented limit), content is preserved.
	return unwrap(src)
		// eslint-disable-next-line no-control-regex -- verbatim placeholder marker
		.replace(/\u0001(\d+)\u0001/g, (_, idx: string) => `\`\`\`\n${verbatim[Number(idx)] ?? ""}\n\`\`\``)
		.replace(/\n{3,}/g, "\n\n")
		.trim() + "\n";
}

export function orgToMarkdown(org: string): string {
	const out: string[] = [];
	let srcBlock = false;
	for (const line of org.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		if (/^#\+BEGIN_SRC/i.test(line)) { srcBlock = true; out.push("```"); continue; }
		if (/^#\+END_SRC/i.test(line)) { srcBlock = false; out.push("```"); continue; }
		if (srcBlock) { out.push(line); continue; }
		if (/^#\+TITLE:\s*/i.test(line)) { out.push(`# ${line.replace(/^#\+TITLE:\s*/i, "")}`, ""); continue; }
		if (line.startsWith("#+") || /^#\s/.test(line)) continue;
		const heading = /^(\*+)\s+(.*)$/.exec(line);
		if (heading) { out.push("", `${"#".repeat(Math.min(6, heading[1]!.length))} ${orgInline(heading[2]!)}`, ""); continue; }
		if (/^\s*\|.*\|\s*$/.test(line)) { out.push(line.trim()); continue; }
		const item = /^(\s*)([-+]|\d+[.)])\s+(?:\[[ xX-]\]\s+)?(.*)$/.exec(line);
		if (item) { out.push(`${item[1]}${/\d/.test(item[2]!) ? item[2] : "-"} ${orgInline(item[3]!)}`); continue; }
		out.push(orgInline(line));
	}
	// Org tables need a separator row for the Markdown table parser.
	for (let i = 0; i + 1 < out.length; i += 1) {
		if (/^\|.*\|$/.test(out[i]!) && /^\|[-+|]+\|$/.test(out[i + 1]!)) {
			const cells = out[i]!.split("|").length - 2;
			out[i + 1] = `| ${Array.from({ length: cells }, () => "---").join(" | ")} |`;
		}
	}
	return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function orgInline(text: string): string {
	return text
		.replace(/\[\[([^\]|]+)\]\[([^\]]+)\]\]/g, "[$2]($1)")
		.replace(/\[\[([^\]]+)\]\]/g, "[$1]($1)")
		.replace(/(^|\s)\*([^*\s][^*]*)\*/g, "$1**$2**")
		.replace(/(^|\s)\/([^/\s][^/]*)\//g, "$1*$2*")
		.replace(/[~=]([^~=\s][^~=]*)[~=]/g, "`$1`")
		.replace(/\+([^+]+)\+/g, "~~$1~~");
}

export function rstToMarkdown(rst: string): string {
	const lines = rst.replace(/^\uFEFF/, "").split(/\r?\n/);
	const out: string[] = [];
	const levels = new Map<string, number>();
	let literal: string[] | null = null;
	const rstInline = (text: string) => text
		.replace(/``([^`]+)``/g, "`$1`")
		.replace(/`([^`<]+)<([^>]+)>`_/g, "[$1]($2)")
		.replace(/:[a-zA-Z]+:`([^`]+)`/g, "$1")
		.replace(/`([^`]+)`_/g, "$1");
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]!;
		if (literal) {
			if (/^\s+\S/.test(line) || !line.trim()) { literal.push(line.replace(/^\s{1,4}/, "")); continue; }
			out.push("```", ...literal.filter((entry, idx, arr) => entry.trim() || (idx > 0 && idx < arr.length - 1)), "```", "");
			literal = null;
		}
		const underline = i + 1 < lines.length && line.trim() && /^([=\-~^"'])\1{2,}\s*$/.test(lines[i + 1]!) && lines[i + 1]!.trim().length >= line.trim().length - 2;
		if (underline) {
			const mark = lines[i + 1]!.trim()[0]!;
			if (!levels.has(mark)) levels.set(mark, levels.size + 1);
			out.push("", `${"#".repeat(Math.min(6, levels.get(mark)!))} ${rstInline(line.trim())}`, "");
			i += 1;
			continue;
		}
		if (/^\.\.\s+(code-block|code|sourcecode)::/.test(line)) { literal = []; continue; }
		if (line.startsWith("..")) continue;
		if (/::\s*$/.test(line) && line.trim() !== "::") { out.push(rstInline(line.replace(/::\s*$/, ":")), ""); literal = []; continue; }
		if (line.trim() === "::") { literal = []; continue; }
		const item = /^(\s*)([-*+]|\d+[.)]|#\.)\s+(.*)$/.exec(line);
		if (item) { out.push(`${item[1]}${/\d|#/.test(item[2]!) ? "1." : "-"} ${rstInline(item[3]!)}`); continue; }
		out.push(rstInline(line));
	}
	if (literal) out.push("```", ...literal, "```");
	return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function wikiToMarkdown(wiki: string): string {
	const out: string[] = [];
	let table: string[][] | null = null;
	const flushTable = () => {
		if (!table || table.length === 0) { table = null; return; }
		const width = Math.max(...table.map((row) => row.length));
		const pad = (row: string[]) => Array.from({ length: width }, (_, idx) => (row[idx] ?? "").replace(/\|/g, "\\|"));
		out.push(`| ${pad(table[0]!).join(" | ")} |`, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
			...table.slice(1).map((row) => `| ${pad(row).join(" | ")} |`), "");
		table = null;
	};
	const wikiInline = (text: string) => text
		.replace(/\{\{[^{}]*\}\}/g, "")
		.replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, "")
		.replace(/'''''(.+?)'''''/g, "***$1***")
		.replace(/'''(.+?)'''/g, "**$1**")
		.replace(/''(.+?)''/g, "*$1*")
		.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "[$2]($1)")
		.replace(/\[\[([^\]]+)\]\]/g, "[$1]($1)")
		.replace(/\[(https?:\/\/\S+)\s+([^\]]+)\]/g, "[$2]($1)")
		.replace(/<\/?(?:nowiki|small|big|sub|sup)>/g, "");
	for (const rawLine of wiki.replace(/^\uFEFF/, "").split(/\r?\n/)) {
		const line = rawLine;
		if (line.startsWith("{|")) { table = []; continue; }
		if (line.startsWith("|}")) { flushTable(); continue; }
		if (table) {
			if (line.startsWith("|-")) { if (table.length === 0 || table[table.length - 1]!.length) table.push([]); continue; }
			const cell = /^[|!]\s*(.*)$/.exec(line);
			if (cell) {
				if (table.length === 0) table.push([]);
				for (const part of cell[1]!.split(/\s*(?:\|\||!!)\s*/)) table[table.length - 1]!.push(wikiInline(part.replace(/^[^|]*\|/, (m) => (m.includes("=") ? "" : m)).trim()));
				continue;
			}
			continue;
		}
		const heading = /^(={1,6})\s*(.+?)\s*\1\s*$/.exec(line);
		if (heading) { out.push("", `${"#".repeat(heading[1]!.length)} ${wikiInline(heading[2]!)}`, ""); continue; }
		if (/^-{4,}\s*$/.test(line)) { out.push("", "---", ""); continue; }
		const item = /^([*#]+)\s*(.*)$/.exec(line);
		if (item && item[2]) {
			out.push(`${"  ".repeat(item[1]!.length - 1)}${item[1]!.endsWith("#") ? "1." : "-"} ${wikiInline(item[2])}`);
			continue;
		}
		if (line.startsWith(" ") && line.trim()) { out.push("```", line.slice(1), "```"); continue; }
		out.push(wikiInline(line));
	}
	flushTable();
	return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

type NotebookCell = { cell_type?: string; source?: string | string[] };

export function ipynbCells(text: string): NotebookCell[] {
	const data = JSON.parse(text) as { cells?: NotebookCell[] };
	if (!Array.isArray(data.cells)) throw new Error("Not a Jupyter notebook (no cells)");
	return data.cells;
}

export function ipynbToMarkdown(text: string): string {
	const parts: string[] = [];
	for (const cell of ipynbCells(text)) {
		const source = Array.isArray(cell.source) ? cell.source.join("") : (cell.source ?? "");
		if (!source.trim()) continue;
		if (cell.cell_type === "code") parts.push(`\`\`\`python\n${source.replace(/\n$/, "")}\n\`\`\``);
		else parts.push(source.trim());
	}
	return parts.join("\n\n") + "\n";
}

export function ipynbToPython(text: string): string {
	const parts: string[] = [];
	for (const cell of ipynbCells(text)) {
		const source = Array.isArray(cell.source) ? cell.source.join("") : (cell.source ?? "");
		if (!source.trim()) continue;
		if (cell.cell_type === "code") parts.push(source.replace(/\n$/, ""));
		else parts.push(source.split(/\r?\n/).map((line) => (line ? `# ${line}` : "#")).join("\n"));
	}
	return parts.join("\n\n\n") + "\n";
}

/* ------------------------------------------------------------ DOCX read -- */

export async function docxToBlocks(bytes: Uint8Array): Promise<DocBlock[]> {
	const parts = await readZipTextEntries(bytes, (name) =>
		["word/document.xml", "word/_rels/document.xml.rels", "word/numbering.xml", "word/styles.xml"].includes(name));
	const documentXml = parts.get("word/document.xml");
	if (!documentXml) throw new Error("Not a DOCX document (word/document.xml missing)");
	const rels = new Map<string, string>();
	const relsXml = parts.get("word/_rels/document.xml.rels");
	if (relsXml) {
		for (const rel of xmlChildren(parseXmlTree(relsXml))) {
			if (rel.attrs.Id && rel.attrs.Target) rels.set(rel.attrs.Id, rel.attrs.Target);
		}
	}
	// numId -> ordered? via abstractNum format of level 0.
	const orderedByNum = new Map<string, boolean>();
	const numberingXml = parts.get("word/numbering.xml");
	if (numberingXml) {
		const numbering = parseXmlTree(numberingXml);
		const formatByAbstract = new Map<string, string>();
		for (const abstract of xmlChildren(numbering, "w:abstractNum")) {
			const level = xmlChildren(abstract, "w:lvl")[0];
			const format = level ? xmlChildren(level, "w:numFmt")[0]?.attrs["w:val"] : undefined;
			if (abstract.attrs["w:abstractNumId"]) formatByAbstract.set(abstract.attrs["w:abstractNumId"], format ?? "bullet");
		}
		for (const num of xmlChildren(numbering, "w:num")) {
			const abstractId = xmlChildren(num, "w:abstractNumId")[0]?.attrs["w:val"];
			const format = abstractId ? formatByAbstract.get(abstractId) : undefined;
			if (num.attrs["w:numId"]) orderedByNum.set(num.attrs["w:numId"], Boolean(format && format !== "bullet" && format !== "none"));
		}
	}
	// styleId -> display name ("Heading201" -> "Heading_20_1" from LibreOffice).
	const styleNames = new Map<string, string>();
	const stylesXml = parts.get("word/styles.xml");
	if (stylesXml) {
		for (const style of xmlChildren(parseXmlTree(stylesXml), "w:style")) {
			const name = xmlChildren(style, "w:name")[0]?.attrs["w:val"];
			if (style.attrs["w:styleId"] && name) styleNames.set(style.attrs["w:styleId"], name);
		}
	}
	const runInlines = (node: XmlNode, link?: string): DocInline[] => {
		const out: DocInline[] = [];
		for (const child of xmlChildren(node)) {
			if (child.tag === "w:r") {
				const rPr = xmlChildren(child, "w:rPr")[0];
				const flag = (tag: string) => {
					const el = rPr ? xmlChildren(rPr, tag)[0] : undefined;
					return Boolean(el && el.attrs["w:val"] !== "false" && el.attrs["w:val"] !== "0");
				};
				const style = { bold: flag("w:b") || undefined, italic: flag("w:i") || undefined, strike: flag("w:strike") || undefined, link };
				for (const part of xmlChildren(child)) {
					if (part.tag === "w:t") out.push({ text: xmlText(part), ...style });
					else if (part.tag === "w:tab") out.push({ text: "\t", ...style });
					else if (part.tag === "w:br" || part.tag === "w:cr") out.push({ text: "\n", ...style });
				}
			} else if (child.tag === "w:hyperlink") {
				out.push(...runInlines(child, rels.get(child.attrs["r:id"] ?? "") ?? link));
			} else if (child.tag !== "w:pPr" && child.tag !== "w:bookmarkStart" && child.tag !== "w:bookmarkEnd" && child.tag !== "w:proofErr") {
				out.push(...runInlines(child, link));
			}
		}
		return mergeInlines(out);
	};
	const paragraphBlock = (p: XmlNode): DocBlock | { listItem: boolean; ordered: boolean; inlines: DocInline[] } | null => {
		const pPr = xmlChildren(p, "w:pPr")[0];
		const styleId = pPr ? (xmlChildren(pPr, "w:pStyle")[0]?.attrs["w:val"] ?? "") : "";
		const styleName = (styleNames.get(styleId) ?? styleId).replace(/_20_/g, " ");
		const inlines = runInlines(p);
		const heading = /^(?:heading|nadpis)\s*([1-6])$/i.exec(styleName)
			?? /^Heading(?:20)?([1-6])$/.exec(styleId);
		if (heading) return { kind: "heading", level: Number(heading[1]), inlines };
		if (/^title$/i.test(styleName)) return { kind: "heading", level: 1, inlines };
		const numPr = pPr ? xmlChildren(pPr, "w:numPr")[0] : undefined;
		if (numPr) {
			const numId = xmlChildren(numPr, "w:numId")[0]?.attrs["w:val"] ?? "";
			return { listItem: true, ordered: orderedByNum.get(numId) ?? false, inlines };
		}
		if (/quote/i.test(styleName)) return { kind: "quote", inlines };
		if (/^(code|sourcecode|htmlpreformatted)$/i.test(styleName.replace(/\s/g, ""))) return { kind: "code", text: inlinesToText(inlines) };
		if (!inlinesToText(inlines).trim()) return null;
		return { kind: "paragraph", inlines };
	};
	const body = xmlFind(parseXmlTree(documentXml), "w:body");
	if (!body) throw new Error("DOCX document has no body");
	const blocks: DocBlock[] = [];
	for (const child of xmlChildren(body)) {
		if (child.tag === "w:p") {
			const block = paragraphBlock(child);
			if (!block) continue;
			if ("listItem" in block) {
				const prev = blocks[blocks.length - 1];
				if (prev?.kind === "list" && prev.ordered === block.ordered) prev.items.push(block.inlines);
				else blocks.push({ kind: "list", ordered: block.ordered, items: [block.inlines] });
			} else if (block.kind === "code" && blocks[blocks.length - 1]?.kind === "code") {
				(blocks[blocks.length - 1] as { text: string }).text += `\n${block.text}`;
			} else blocks.push(block);
		} else if (child.tag === "w:tbl") {
			const rows = xmlChildren(child, "w:tr").map((tr) =>
				xmlChildren(tr, "w:tc").map((tc) =>
					xmlChildren(tc, "w:p").map((p) => inlinesToText(runInlines(p))).join(" ").trim()));
			if (rows.length) blocks.push({ kind: "table", rows });
		}
	}
	return blocks;
}

/* ------------------------------------------------------------- ODT read -- */

export async function odtToBlocks(bytes: Uint8Array): Promise<DocBlock[]> {
	const parts = await readZipTextEntries(bytes, (name) => name === "content.xml");
	const contentXml = parts.get("content.xml");
	if (!contentXml) throw new Error("Not an ODT document (content.xml missing)");
	const root = parseXmlTree(contentXml);
	// Automatic text styles: name -> bold/italic/strike.
	const styleFlags = new Map<string, Partial<DocInline>>();
	const collectStyles = (node: XmlNode) => {
		for (const child of xmlChildren(node)) {
			if (child.tag === "style:style" && child.attrs["style:name"]) {
				const props = xmlChildren(child, "style:text-properties")[0];
				if (props) {
					styleFlags.set(child.attrs["style:name"], {
						bold: props.attrs["fo:font-weight"] === "bold" || undefined,
						italic: props.attrs["fo:font-style"] === "italic" || undefined,
						strike: (props.attrs["style:text-line-through-style"] && props.attrs["style:text-line-through-style"] !== "none") || undefined,
					});
				}
			}
			collectStyles(child);
		}
	};
	collectStyles(root);
	const inlineOf = (node: XmlNode | string, style: Partial<DocInline> = {}): DocInline[] => {
		if (typeof node === "string") return [{ text: node, ...style }];
		if (node.tag === "text:s") return [{ text: " ".repeat(Number(node.attrs["text:c"] ?? 1) || 1), ...style }];
		if (node.tag === "text:tab") return [{ text: "\t", ...style }];
		if (node.tag === "text:line-break") return [{ text: "\n", ...style }];
		const next = { ...style, ...(node.attrs["text:style-name"] ? styleFlags.get(node.attrs["text:style-name"]) : undefined) };
		if (node.tag === "text:a" && node.attrs["xlink:href"]) next.link = node.attrs["xlink:href"];
		return node.children.flatMap((child) => inlineOf(child, next));
	};
	const listOrdered = new Map<string, boolean>();
	const collectListStyles = (node: XmlNode) => {
		for (const child of xmlChildren(node)) {
			if (child.tag === "text:list-style" && child.attrs["style:name"]) {
				const level = xmlChildren(child)[0];
				listOrdered.set(child.attrs["style:name"], level?.tag === "text:list-level-style-number");
			}
			collectListStyles(child);
		}
	};
	collectListStyles(root);
	const text = xmlFind(root, "office:text") ?? root;
	const blocks: DocBlock[] = [];
	const walkList = (list: XmlNode, ordered: boolean) => {
		const items: DocInline[][] = [];
		for (const item of xmlChildren(list, "text:list-item")) {
			const paragraphs = xmlChildren(item).filter((child) => child.tag === "text:p" || child.tag === "text:h");
			items.push(mergeInlines(paragraphs.flatMap((p) => inlineOf(p))));
			for (const sub of xmlChildren(item, "text:list")) walkList(sub, ordered);
		}
		if (items.length) blocks.push({ kind: "list", ordered, items });
	};
	const walk = (node: XmlNode) => {
		for (const child of xmlChildren(node)) {
			if (child.tag === "text:h") {
				blocks.push({ kind: "heading", level: Math.min(6, Number(child.attrs["text:outline-level"] ?? 1) || 1), inlines: mergeInlines(inlineOf(child)) });
			} else if (child.tag === "text:p") {
				const inlines = mergeInlines(inlineOf(child));
				const styleName = child.attrs["text:style-name"] ?? "";
				if (/code|preformatted/i.test(styleName)) {
					const prev = blocks[blocks.length - 1];
					if (prev?.kind === "code") prev.text += `\n${inlinesToText(inlines)}`;
					else blocks.push({ kind: "code", text: inlinesToText(inlines) });
				} else if (/quote/i.test(styleName)) blocks.push({ kind: "quote", inlines });
				else if (inlinesToText(inlines).trim()) blocks.push({ kind: "paragraph", inlines });
			} else if (child.tag === "text:list") {
				const styleName = child.attrs["text:style-name"] ?? "";
				walkList(child, listOrdered.get(styleName) ?? /number|ordered/i.test(styleName));
			} else if (child.tag === "table:table") {
				const rowNodes: XmlNode[] = [];
				const collectRows = (node2: XmlNode) => {
					for (const part of xmlChildren(node2)) {
						if (part.tag === "table:table-row") rowNodes.push(part);
						else if (part.tag === "table:table-header-rows" || part.tag === "table:table-rows") collectRows(part);
					}
				};
				collectRows(child);
				const rows = rowNodes.map((tr) =>
					xmlChildren(tr).filter((tc) => tc.tag === "table:table-cell" || tc.tag === "table:covered-table-cell")
						.map((tc) => xmlChildren(tc, "text:p").map((p) => inlinesToText(mergeInlines(inlineOf(p)))).join(" ").trim()));
				if (rows.length) blocks.push({ kind: "table", rows });
			} else if (child.tag !== "text:sequence-decls" && child.tag !== "office:forms") {
				walk(child);
			}
		}
	};
	walk(text);
	return blocks;
}

/* ------------------------------------------------------------ serializers -- */

function inlineToMarkdown(inlines: DocInline[]): string {
	return inlines.map((part) => {
		let text = part.text;
		if (part.code) text = `\`${text.replace(/`/g, "'")}\``;
		else {
			if (part.bold && part.italic) text = `***${text}***`;
			else if (part.bold) text = `**${text}**`;
			else if (part.italic) text = `*${text}*`;
			if (part.strike) text = `~~${text}~~`;
		}
		if (part.link) text = `[${text}](${part.link})`;
		return text;
	}).join("");
}

export function blocksToMarkdown(blocks: DocBlock[]): string {
	const parts = blocks.map((block) => {
		switch (block.kind) {
			case "heading": return `${"#".repeat(block.level)} ${inlineToMarkdown(block.inlines)}`;
			case "paragraph": return inlineToMarkdown(block.inlines);
			case "quote": return inlineToMarkdown(block.inlines).split("\n").map((line) => `> ${line}`).join("\n");
			case "code": return `\`\`\`\n${block.text}\n\`\`\``;
			case "hr": return "---";
			case "list": return block.items.map((item, idx) => `${block.ordered ? `${idx + 1}.` : "-"} ${inlineToMarkdown(item)}`).join("\n");
			case "table": {
				if (block.rows.length === 0) return "";
				const width = Math.max(...block.rows.map((row) => row.length));
				const pad = (row: string[]) => Array.from({ length: width }, (_, idx) => (row[idx] ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
				const [head, ...rest] = block.rows;
				return [`| ${pad(head!).join(" | ")} |`, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
					...rest.map((row) => `| ${pad(row).join(" | ")} |`)].join("\n");
			}
		}
	});
	return parts.filter((part) => part.trim()).join("\n\n") + "\n";
}

function inlineToHtml(inlines: DocInline[]): string {
	return inlines.map((part) => {
		let text = escapeXml(part.text).replace(/\n/g, "<br>");
		if (part.code) text = `<code>${text}</code>`;
		if (part.bold) text = `<strong>${text}</strong>`;
		if (part.italic) text = `<em>${text}</em>`;
		if (part.strike) text = `<s>${text}</s>`;
		if (part.link && /^(https?:|mailto:|#|\/)/.test(part.link)) text = `<a href="${escapeXml(part.link)}">${text}</a>`;
		return text;
	}).join("");
}

export function blocksToHtml(blocks: DocBlock[], title = "Document"): string {
	const body = blocks.map((block) => {
		switch (block.kind) {
			case "heading": return `<h${block.level}>${inlineToHtml(block.inlines)}</h${block.level}>`;
			case "paragraph": return `<p>${inlineToHtml(block.inlines)}</p>`;
			case "quote": return `<blockquote><p>${inlineToHtml(block.inlines)}</p></blockquote>`;
			case "code": return `<pre><code>${escapeXml(block.text)}</code></pre>`;
			case "hr": return "<hr>";
			case "list": {
				const tag = block.ordered ? "ol" : "ul";
				return `<${tag}>${block.items.map((item) => `<li>${inlineToHtml(item)}</li>`).join("")}</${tag}>`;
			}
			case "table": {
				if (block.rows.length === 0) return "";
				const [head, ...rest] = block.rows;
				const headHtml = `<tr>${head!.map((cell) => `<th>${escapeXml(cell)}</th>`).join("")}</tr>`;
				const rowsHtml = rest.map((row) => `<tr>${row.map((cell) => `<td>${escapeXml(cell)}</td>`).join("")}</tr>`).join("");
				return `<table><thead>${headHtml}</thead><tbody>${rowsHtml}</tbody></table>`;
			}
		}
	}).join("\n");
	return `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>${escapeXml(title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.6}table{border-collapse:collapse}td,th{border:1px solid #d1d5db;padding:6px 10px}pre{background:#f3f4f6;padding:12px;overflow:auto}blockquote{border-left:3px solid #d1d5db;margin-left:0;padding-left:16px;color:#4b5563}</style></head>\n<body>\n${body}\n</body>\n</html>\n`;
}

export function blocksToText(blocks: DocBlock[]): string {
	const parts = blocks.map((block) => {
		switch (block.kind) {
			case "heading": case "paragraph": case "quote": return inlinesToText(block.inlines);
			case "code": return block.text;
			case "hr": return "---";
			case "list": return block.items.map((item, idx) => `${block.ordered ? `${idx + 1}.` : "-"} ${inlinesToText(item)}`).join("\n");
			case "table": return block.rows.map((row) => row.join("\t")).join("\n");
		}
	});
	return parts.filter((part) => part.trim()).join("\n\n") + "\n";
}

function rtfEscape(text: string): string {
	let out = "";
	for (const ch of text) {
		const code = ch.codePointAt(0)!;
		if (ch === "\\" || ch === "{" || ch === "}") out += `\\${ch}`;
		else if (ch === "\n") out += "\\line ";
		else if (ch === "\t") out += "\\tab ";
		else if (code < 128) out += ch;
		else if (code <= 0xffff) out += `\\u${code > 32767 ? code - 65536 : code}?`;
		else {
			const surrogate = code - 0x10000;
			const high = 0xd800 + (surrogate >> 10);
			const low = 0xdc00 + (surrogate & 0x3ff);
			out += `\\u${high - 65536}?\\u${low - 65536}?`;
		}
	}
	return out;
}

function rtfInlines(inlines: DocInline[]): string {
	return inlines.map((part) => {
		const flags = `${part.bold ? "\\b" : ""}${part.italic ? "\\i" : ""}${part.strike ? "\\strike" : ""}`;
		const reset = `${part.bold ? "\\b0" : ""}${part.italic ? "\\i0" : ""}${part.strike ? "\\strike0" : ""}`;
		const inner = flags ? `${flags} ${rtfEscape(part.text)}${reset} ` : rtfEscape(part.text);
		return part.link && /^(https?:|mailto:)/.test(part.link)
			? `{\\field{\\*\\fldinst HYPERLINK "${part.link.replace(/"/g, "")}"}{\\fldrslt\\ul ${inner}\\ulnone }}`
			: inner;
	}).join("");
}

export function blocksToRtf(blocks: DocBlock[]): string {
	const headingSizes = [36, 32, 28, 26, 24, 24];
	const body = blocks.map((block) => {
		switch (block.kind) {
			case "heading": return `\\pard\\keepn\\fs${headingSizes[block.level - 1] ?? 24}\\b ${rtfInlines(block.inlines)}\\b0\\fs24\\par`;
			case "paragraph": return `\\pard ${rtfInlines(block.inlines)}\\par`;
			case "quote": return `\\pard\\li720\\i ${rtfInlines(block.inlines)}\\i0\\par`;
			case "code": return block.text.split("\n").map((line) => `\\pard\\f1\\fs20 ${rtfEscape(line)}\\fs24\\par`).join("\n");
			case "hr": return "\\pard \\par";
			case "list": return block.items.map((item, idx) =>
				`\\pard\\li720\\fi-360 ${block.ordered ? `${idx + 1}.` : "\\bullet"} ${rtfInlines(item)}\\par`).join("\n");
			case "table": return block.rows.map((row) => `\\pard ${row.map((cell) => rtfEscape(cell)).join("\\tab ")}\\par`).join("\n");
		}
	}).join("\n");
	return `{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0 Calibri;}{\\f1 Consolas;}}\\fs24\n${body}\n}\n`;
}

/* ------------------------------------------------------------- DOCX write -- */

export function blocksToDocx(blocks: DocBlock[], title = "Document"): Uint8Array {
	const links: string[] = [];
	const runXml = (part: DocInline): string => {
		const props = [
			part.bold ? "<w:b/>" : "",
			part.italic ? "<w:i/>" : "",
			part.strike ? "<w:strike/>" : "",
			part.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : "",
			part.link ? '<w:color w:val="0563C1"/><w:u w:val="single"/>' : "",
		].join("");
		const segments = part.text.split("\n").map((segment) =>
			`<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(segment)}</w:t></w:r>`);
		const joined = segments.join("<w:r><w:br/></w:r>");
		if (part.link && /^(https?:|mailto:)/.test(part.link)) {
			links.push(part.link);
			return `<w:hyperlink r:id="rId${100 + links.length - 1}">${joined}</w:hyperlink>`;
		}
		return joined;
	};
	const paragraphXml = (inlines: DocInline[], style?: string, numId?: number) => {
		const pPr = [
			style ? `<w:pStyle w:val="${style}"/>` : "",
			numId ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` : "",
		].join("");
		return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inlines.map(runXml).join("")}</w:p>`;
	};
	const bodyParts: string[] = [];
	for (const block of blocks) {
		switch (block.kind) {
			case "heading": bodyParts.push(paragraphXml(block.inlines, `Heading${block.level}`)); break;
			case "paragraph": bodyParts.push(paragraphXml(block.inlines)); break;
			case "quote": bodyParts.push(paragraphXml(block.inlines, "Quote")); break;
			case "code": for (const line of block.text.split("\n")) bodyParts.push(paragraphXml([{ text: line, code: true }], "Code")); break;
			case "hr": bodyParts.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D1D5DB"/></w:pBdr></w:pPr></w:p>'); break;
			case "list": for (const item of block.items) bodyParts.push(paragraphXml(item, "ListParagraph", block.ordered ? 2 : 1)); break;
			case "table": {
				const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
					.map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>`).join("");
				const rows = block.rows.map((row, rowIdx) =>
					`<w:tr>${rowIdx === 0 ? '<w:trPr><w:tblHeader w:val="true"/></w:trPr>' : ""}${row.map((cell) =>
						`<w:tc>${paragraphXml([{ text: cell, bold: rowIdx === 0 || undefined }])}</w:tc>`).join("")}</w:tr>`).join("");
				bodyParts.push(`<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr>${rows}</w:tbl>`);
				bodyParts.push(paragraphXml([]));
				break;
			}
		}
	}
	const headingStyles = [32, 28, 24, 22, 20, 20].map((size, idx) =>
		`<w:style w:type="paragraph" w:styleId="Heading${idx + 1}"><w:name w:val="heading ${idx + 1}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${idx}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`).join("");
	const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr></w:style>${headingStyles}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style></w:styles>`;
	const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
	const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${bodyParts.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`;
	const linkRels = links.map((href, idx) =>
		`<Relationship Id="rId${100 + idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(href)}" TargetMode="External"/>`).join("");
	return buildStoredZip([
		{ name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
		{ name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
		{ name: "docProps/core.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>` },
		{ name: "word/document.xml", data: document },
		{ name: "word/styles.xml", data: styles },
		{ name: "word/numbering.xml", data: numbering },
		{ name: "word/_rels/document.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${linkRels}</Relationships>` },
	]);
}

/* -------------------------------------------------------------- ODT write -- */

export function blocksToOdt(blocks: DocBlock[], title = "Document"): Uint8Array {
	const inlineStyles = new Map<string, string>();
	const styleNameFor = (part: DocInline): string | null => {
		const key = `${part.bold ? "b" : ""}${part.italic ? "i" : ""}${part.strike ? "s" : ""}${part.code ? "c" : ""}`;
		if (!key) return null;
		if (!inlineStyles.has(key)) inlineStyles.set(key, `T${key}`);
		return inlineStyles.get(key)!;
	};
	const inlineXml = (inlines: DocInline[]): string => inlines.map((part) => {
		const segments = part.text.split("\n").map((segment) => escapeXml(segment)).join("<text:line-break/>");
		const style = styleNameFor(part);
		const inner = style ? `<text:span text:style-name="${style}">${segments}</text:span>` : segments;
		return part.link && /^(https?:|mailto:)/.test(part.link)
			? `<text:a xlink:type="simple" xlink:href="${escapeXml(part.link)}">${inner}</text:a>` : inner;
	}).join("");
	const bodyParts: string[] = [];
	for (const block of blocks) {
		switch (block.kind) {
			case "heading": bodyParts.push(`<text:h text:style-name="Heading_20_${block.level}" text:outline-level="${block.level}">${inlineXml(block.inlines)}</text:h>`); break;
			case "paragraph": bodyParts.push(`<text:p>${inlineXml(block.inlines)}</text:p>`); break;
			case "quote": bodyParts.push(`<text:p text:style-name="Quote">${inlineXml(block.inlines)}</text:p>`); break;
			case "code": for (const line of block.text.split("\n")) bodyParts.push(`<text:p text:style-name="Code">${escapeXml(line) || " "}</text:p>`); break;
			case "hr": bodyParts.push("<text:p/>"); break;
			case "list": {
				const items = block.items.map((item) => `<text:list-item><text:p>${inlineXml(item)}</text:p></text:list-item>`).join("");
				bodyParts.push(`<text:list text:style-name="${block.ordered ? "ListNumber" : "ListBullet"}">${items}</text:list>`);
				break;
			}
			case "table": {
				const width = Math.max(1, ...block.rows.map((row) => row.length));
				const columns = Array.from({ length: width }, () => "<table:table-column/>").join("");
				const rows = block.rows.map((row, rowIdx) =>
					`<table:table-row>${Array.from({ length: width }, (_, idx) =>
						`<table:table-cell office:value-type="string"><text:p>${inlineXml([{ text: row[idx] ?? "", bold: rowIdx === 0 || undefined }])}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("");
				bodyParts.push(`<table:table table:name="Table1">${columns}${rows}</table:table>`);
				break;
			}
		}
	}
	const autoStyles = [...inlineStyles.entries()].map(([key, name]) => {
		const props = [
			key.includes("b") ? 'fo:font-weight="bold"' : "",
			key.includes("i") ? 'fo:font-style="italic"' : "",
			key.includes("s") ? 'style:text-line-through-style="solid"' : "",
			key.includes("c") ? 'style:font-name="Consolas"' : "",
		].filter(Boolean).join(" ");
		return `<style:style style:name="${name}" style:family="text"><style:text-properties ${props}/></style:style>`;
	}).join("");
	const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
	const content = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${namespaces} office:version="1.2"><office:automatic-styles>${autoStyles}<text:list-style style:name="ListBullet"><text:list-level-style-bullet text:level="1" text:bullet-char="•"><style:list-level-properties text:min-label-width="0.6cm"/></text:list-level-style-bullet></text:list-style><text:list-style style:name="ListNumber"><text:list-level-style-number text:level="1" style:num-format="1"><style:list-level-properties text:min-label-width="0.6cm"/></text:list-level-style-number></text:list-style></office:automatic-styles><office:body><office:text>${bodyParts.join("")}</office:text></office:body></office:document-content>`;
	const headingStyles = [18, 16, 14, 12, 11, 11].map((size, idx) =>
		`<style:style style:name="Heading_20_${idx + 1}" style:family="paragraph"><style:paragraph-properties fo:margin-top="0.5cm" fo:margin-bottom="0.25cm"/><style:text-properties fo:font-size="${size}pt" fo:font-weight="bold"/></style:style>`).join("");
	const styles = `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles ${namespaces} office:version="1.2"><office:styles>${headingStyles}<style:style style:name="Quote" style:family="paragraph"><style:paragraph-properties fo:margin-left="1cm"/><style:text-properties fo:font-style="italic"/></style:style><style:style style:name="Code" style:family="paragraph"><style:text-properties style:font-name="Consolas" fo:font-size="10pt"/></style:style></office:styles></office:document-styles>`;
	return buildStoredZip([
		{ name: "mimetype", data: "application/vnd.oasis.opendocument.text" },
		{ name: "META-INF/manifest.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>` },
		{ name: "meta.xml", data: `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-meta ${namespaces} xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2"><office:meta><dc:title>${escapeXml(title)}</dc:title></office:meta></office:document-meta>` },
		{ name: "content.xml", data: content },
		{ name: "styles.xml", data: styles },
	]);
}
