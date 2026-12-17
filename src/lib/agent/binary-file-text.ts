import { listZipEntries, readZipEntryBytes } from "@/lib/import/zip-utils";
import type { ZipEntry } from "@/lib/import/zip-types";

/*
 * Text extraction for binary Drive files: PDF and the zipped Office/OpenDocument
 * formats (docx/xlsx/pptx, odt/ods/odp), plus RTF. This is what lets the
 * document index (RAG) and the assistant read files that are not stored in a
 * native workspace format.
 *
 * PDF: @cantoo/pdf-lib (already a dependency for the PDF tools) parses the
 * file — xref/object streams, stream filters, decryption transform — and this
 * module interprets the page content streams itself (Tj/TJ, font switching,
 * ToUnicode CMaps, WinAnsi/Differences encodings). Pages are joined with form
 * feeds, which the RAG chunker turns into "strana N" section labels, so
 * citations can name the page: [smlouva.pdf, strana 2].
 *
 * Office/OpenDocument: the XML parts are read through the capped zip reader
 * (declared-size and CRC checks), never inflating an entry past its cap.
 * Legacy OLE binaries (.doc/.xls/.ppt) have no extractor and stay unreadable;
 * scanned PDFs without a text layer extract to nothing (OCR is a client tool).
 *
 * Everything is bounded by the caller's character cap: extraction stops early
 * and reports `truncated` instead of building an unbounded string.
 */

export type BinaryFileText = { text: string; truncated: boolean };

const MAX_ZIP_ENTRY_BYTES = 24 * 1024 * 1024;
const MAX_PDF_PAGES = 1_000;

class TextBudget {
	parts: string[] = [];
	length = 0;
	truncated = false;
	constructor(private maxChars: number) {}
	/** Appends text; returns false once the budget is exhausted. */
	add(text: string): boolean {
		if (!text) return this.length < this.maxChars;
		if (this.length + text.length > this.maxChars) {
			this.parts.push(text.slice(0, Math.max(0, this.maxChars - this.length)));
			this.length = this.maxChars;
			this.truncated = true;
			return false;
		}
		this.parts.push(text);
		this.length += text.length;
		return true;
	}
	result(): BinaryFileText {
		return { text: this.parts.join(""), truncated: this.truncated };
	}
}

/* ------------------------------------------------------------------ XML bits */

const XML_ENTITIES: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};

export function decodeXmlEntities(text: string): string {
	return text.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (whole, dec, hex, name) => {
		if (dec) return safeCodePoint(Number(dec));
		if (hex) return safeCodePoint(Number.parseInt(hex, 16));
		return XML_ENTITIES[name] ?? whole;
	});
}

function safeCodePoint(code: number): string {
	return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
}

/** Inner text of every `<prefix:tag …>…</prefix:tag>` in order, entities decoded. */
function xmlTagTexts(xml: string, tag: string): string[] {
	const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "g");
	return [...xml.matchAll(pattern)].map((match) => decodeXmlEntities(match[1]!));
}

/**
 * Paragraphs of an XML part: split on the paragraph end tag, then join the
 * run texts inside each paragraph. Tab/break markers must be substituted by
 * the caller before splitting when the format has them.
 */
function xmlParagraphs(xml: string, paragraphTag: string, textTag: string): string[] {
	return xml
		.split(new RegExp(`</${paragraphTag}>`))
		.map((chunk) => xmlTagTexts(chunk, textTag).join(""))
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.filter((line) => line.trim().length > 0);
}

async function readZipXml(blob: Blob, entries: ZipEntry[], name: string): Promise<string | null> {
	const entry = entries.find((candidate) => candidate.name === name);
	if (!entry || entry.size > MAX_ZIP_ENTRY_BYTES) return null;
	try {
		return new TextDecoder().decode(await readZipEntryBytes(blob, entry, MAX_ZIP_ENTRY_BYTES));
	} catch {
		return null;
	}
}

function zipBlob(bytes: Uint8Array): Blob {
	return new Blob([bytes as BlobPart]);
}

/* ------------------------------------------------------------- OOXML / ODF */

async function docxText(bytes: Uint8Array, maxChars: number): Promise<BinaryFileText | null> {
	const blob = zipBlob(bytes);
	const entries = await listZipEntries(blob).catch(() => null);
	if (!entries) return null;
	const budget = new TextBudget(maxChars);
	// Body first, then footnotes/endnotes when present.
	for (const part of ["word/document.xml", "word/footnotes.xml", "word/endnotes.xml"]) {
		const xml = await readZipXml(blob, entries, part);
		if (!xml) continue;
		// Tab/break markers become run text so paragraph joining keeps them.
		const prepared = xml
			.replace(/<w:tab(?:\s[^>]*)?\/>/g, "<w:t>\t</w:t>")
			.replace(/<w:br(?:\s[^>]*)?\/>/g, "<w:t>\n</w:t>")
			.replace(/<w:cr(?:\s[^>]*)?\/>/g, "<w:t>\n</w:t>");
		for (const paragraph of xmlParagraphs(prepared, "w:p", "w:t")) {
			if (!budget.add(`${paragraph}\n\n`)) break;
		}
		if (budget.truncated) break;
	}
	const result = budget.result();
	return result.text.trim() ? result : null;
}

async function pptxText(bytes: Uint8Array, maxChars: number): Promise<BinaryFileText | null> {
	const blob = zipBlob(bytes);
	const entries = await listZipEntries(blob).catch(() => null);
	if (!entries) return null;
	const slides = entries
		.map((entry) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(entry.name))
		.filter((match): match is RegExpExecArray => !!match)
		.sort((a, b) => Number(a[1]) - Number(b[1]));
	if (!slides.length) return null;
	const budget = new TextBudget(maxChars);
	for (const [index, match] of slides.entries()) {
		const xml = await readZipXml(blob, entries, match[0]);
		if (!xml) continue;
		const paragraphs = xmlParagraphs(xml.replace(/<a:br(?:\s[^>]*)?\/>/g, "<a:t>\n</a:t>"), "a:p", "a:t");
		if (!paragraphs.length) continue;
		// "Slide N: title" is the section heading the RAG chunker cites.
		const [title, ...body] = paragraphs;
		if (!budget.add(`Slide ${index + 1}: ${title!.slice(0, 120)}\n${body.join("\n")}\n\n`)) break;
	}
	const result = budget.result();
	return result.text.trim() ? result : null;
}

function columnIndex(cellRef: string): number {
	const letters = /^[A-Z]+/.exec(cellRef)?.[0] ?? "";
	let index = 0;
	for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
	return Math.max(0, index - 1);
}

async function xlsxText(bytes: Uint8Array, maxChars: number): Promise<BinaryFileText | null> {
	const blob = zipBlob(bytes);
	const entries = await listZipEntries(blob).catch(() => null);
	if (!entries) return null;
	const sharedXml = await readZipXml(blob, entries, "xl/sharedStrings.xml");
	const shared = sharedXml
		? sharedXml.split("</si>").map((chunk) => xmlTagTexts(chunk, "t").join(""))
		: [];
	// Sheet order and names come from workbook.xml + its rels; fall back to part names.
	const workbookXml = await readZipXml(blob, entries, "xl/workbook.xml");
	const relsXml = await readZipXml(blob, entries, "xl/_rels/workbook.xml.rels");
	const relTargets = new Map<string, string>();
	if (relsXml) {
		for (const match of relsXml.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)) {
			relTargets.set(match[1]!, match[2]!.replace(/^\/?xl\//, "").replace(/^\//, ""));
		}
	}
	type SheetPart = { name: string; part: string };
	let sheets: SheetPart[] = [];
	if (workbookXml) {
		for (const match of workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/g)) {
			const target = relTargets.get(match[2]!);
			if (target) sheets.push({ name: decodeXmlEntities(match[1]!), part: `xl/${target}` });
		}
	}
	if (!sheets.length) {
		sheets = entries
			.map((entry) => /^xl\/worksheets\/(sheet\d+)\.xml$/.exec(entry.name))
			.filter((match): match is RegExpExecArray => !!match)
			.sort((a, b) => a[1]!.localeCompare(b[1]!, undefined, { numeric: true }))
			.map((match, index) => ({ name: `Sheet ${index + 1}`, part: match[0] }));
	}
	if (!sheets.length) return null;
	const budget = new TextBudget(maxChars);
	for (const sheet of sheets) {
		const xml = await readZipXml(blob, entries, sheet.part);
		if (!xml) continue;
		if (!budget.add(`Sheet: ${sheet.name}\n`)) break;
		for (const rowChunk of xml.split("</row>")) {
			const cells: string[] = [];
			for (const cell of rowChunk.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
				const attrs = cell[1]!;
				const inner = cell[2]!;
				const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
				let value = "";
				if (type === "inlineStr") value = xmlTagTexts(inner, "t").join("");
				else {
					const raw = xmlTagTexts(inner, "v")[0] ?? "";
					value = type === "s" ? (shared[Number(raw)] ?? "") : raw;
				}
				const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
				const at = ref ? Math.min(columnIndex(ref), 51) : cells.length;
				while (cells.length < at) cells.push("");
				cells[at] = value.replace(/[\t\n]+/g, " ");
			}
			while (cells.length && cells[cells.length - 1] === "") cells.pop();
			if (cells.some(Boolean) && !budget.add(`${cells.join("\t")}\n`)) break;
		}
		if (budget.truncated || !budget.add("\n")) break;
	}
	const result = budget.result();
	return result.text.trim() ? result : null;
}

/** OpenDocument text/spreadsheet/presentation: one content.xml holds everything. */
async function odfText(bytes: Uint8Array, maxChars: number, spreadsheet: boolean): Promise<BinaryFileText | null> {
	const blob = zipBlob(bytes);
	const entries = await listZipEntries(blob).catch(() => null);
	if (!entries) return null;
	const xml = await readZipXml(blob, entries, "content.xml");
	if (!xml) return null;
	const budget = new TextBudget(maxChars);
	const cellText = (chunk: string) =>
		[...chunk.matchAll(/<text:[ph]\b[^>]*>([\s\S]*?)<\/text:[ph]>/g)]
			.map((match) => odfInline(match[1]!))
			.filter(Boolean)
			.join(" ");
	if (spreadsheet) {
		for (const table of xml.matchAll(/<table:table\b[^>]*\btable:name="([^"]*)"[^>]*>([\s\S]*?)<\/table:table>/g)) {
			if (!budget.add(`Sheet: ${decodeXmlEntities(table[1]!)}\n`)) break;
			for (const rowChunk of table[2]!.split("</table:table-row>")) {
				const cells = [...rowChunk.matchAll(/<table:table-cell\b[^>]*(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)]
					.map((cell) => (cell[1] ? cellText(cell[1]).replace(/[\t\n]+/g, " ") : ""));
				while (cells.length && cells[cells.length - 1] === "") cells.pop();
				if (cells.some(Boolean) && !budget.add(`${cells.join("\t")}\n`)) break;
			}
			if (budget.truncated || !budget.add("\n")) break;
		}
	} else {
		// Paragraphs and headings in document order; table rows become tab lines.
		const body = xml.replace(/<table:table\b[\s\S]*?<\/table:table>/g, (table) =>
			table
				.split("</table:table-row>")
				.map((rowChunk) =>
					[...rowChunk.matchAll(/<table:table-cell\b[^>]*(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)]
						.map((cell) => (cell[1] ? cellText(cell[1]) : ""))
						.join("\t"),
				)
				.filter((line) => line.trim())
				.map((line) => `<text:p>${line}</text:p>`)
				.join(""),
		);
		for (const match of body.matchAll(/<text:[ph]\b[^>]*>([\s\S]*?)<\/text:[ph]>/g)) {
			const line = odfInline(match[1]!);
			if (line.trim() && !budget.add(`${line}\n\n`)) break;
		}
	}
	const result = budget.result();
	return result.text.trim() ? result : null;
}

/** Inline ODF markup (spans, links, spaces, tabs, line breaks) to plain text. */
function odfInline(fragment: string): string {
	return decodeXmlEntities(
		fragment
			.replace(/<text:s(?:\s[^>]*)?\/>/g, " ")
			.replace(/<text:tab(?:\s[^>]*)?\/>/g, "\t")
			.replace(/<text:line-break(?:\s[^>]*)?\/>/g, "\n")
			.replace(/<[^>]+>/g, ""),
	).replace(/[ ]{2,}/g, " ").trim();
}

/* ----------------------------------------------------------------------- RTF */

const RTF_SKIP_DESTINATIONS = new Set([
	"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer",
	"footnote", "annotation", "themedata", "colorschememapping", "latentstyles", "datastore",
]);

/** Minimal RTF reader: paragraphs, tabs, \'hh bytes in the declared code page, \uN. */
export function rtfText(bytes: Uint8Array, maxChars: number): BinaryFileText | null {
	const source = new TextDecoder("latin1").decode(bytes.subarray(0, 4 * 1024 * 1024));
	if (!source.startsWith("{\\rtf")) return null;
	const codePage = /\\ansicpg(\d+)/.exec(source)?.[1];
	let decoder: TextDecoder | null = null;
	if (codePage && codePage !== "1252") {
		try {
			decoder = new TextDecoder(`windows-${codePage}`);
		} catch {
			decoder = null;
		}
	}
	const budget = new TextBudget(maxChars);
	let depth = 0;
	let skipDepth = -1;
	let unicodeSkip = 1;
	let pendingSkip = 0;
	let index = 0;
	const emit = (text: string) => {
		if (skipDepth >= 0) return true;
		if (pendingSkip > 0) {
			pendingSkip -= [...text].length;
			if (pendingSkip >= 0) return true;
			text = [...text].slice(text.length + pendingSkip).join("");
			pendingSkip = 0;
		}
		return budget.add(text);
	};
	while (index < source.length) {
		const char = source[index]!;
		if (char === "{") {
			depth += 1;
			index += 1;
			continue;
		}
		if (char === "}") {
			if (skipDepth === depth) skipDepth = -1;
			depth -= 1;
			index += 1;
			continue;
		}
		if (char === "\\") {
			const rest = source.slice(index + 1, index + 40);
			const hex = /^'([0-9a-fA-F]{2})/.exec(rest);
			if (hex) {
				const byte = Number.parseInt(hex[1]!, 16);
				if (!emit(decoder ? decoder.decode(new Uint8Array([byte])) : winAnsiChar(byte))) break;
				index += 4;
				continue;
			}
			const control = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rest);
			if (control) {
				const word = control[1]!;
				const arg = control[2] ? Number(control[2]) : null;
				if (RTF_SKIP_DESTINATIONS.has(word) && skipDepth < 0) skipDepth = depth;
				else if (word === "par" || word === "line" || word === "sect") { if (!emit("\n")) break; }
				else if (word === "tab") { if (!emit("\t")) break; }
				else if (word === "uc" && arg !== null) unicodeSkip = arg;
				else if (word === "u" && arg !== null) {
					if (!emit(String.fromCodePoint(arg < 0 ? arg + 65_536 : arg))) break;
					pendingSkip = unicodeSkip;
				}
				index += 1 + control[0].length;
				continue;
			}
			const symbol = rest[0] ?? "";
			if (symbol === "\\" || symbol === "{" || symbol === "}") { if (!emit(symbol)) break; }
			else if (symbol === "~") { if (!emit(" ")) break; }
			else if (symbol === "*") skipDepth = skipDepth < 0 ? depth : skipDepth;
			index += 2;
			continue;
		}
		if (char !== "\r" && char !== "\n") {
			// Plain run up to the next control character.
			let end = index;
			while (end < source.length && !"\\{}".includes(source[end]!)) end += 1;
			const run = source.slice(index, end).replace(/[\r\n]+/g, "");
			if (run && !emit(decoder ? decoder.decode(Uint8Array.from(run, (c) => c.charCodeAt(0) & 0xff)) : [...run].map((c) => winAnsiChar(c.charCodeAt(0))).join(""))) break;
			index = end;
			continue;
		}
		index += 1;
	}
	const result = budget.result();
	return result.text.trim() ? { text: result.text.replace(/\n{3,}/g, "\n\n"), truncated: result.truncated } : null;
}

/* ----------------------------------------------------------------------- PDF */

/** WinAnsi (cp1252) 0x80–0x9F; everything else is latin1 identity. */
const WIN_ANSI_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
function winAnsiChar(byte: number): string {
	if (byte >= 0x80 && byte <= 0x9f) return WIN_ANSI_HIGH[byte - 0x80]!;
	return String.fromCharCode(byte);
}

/** Glyph names that appear in Differences arrays for Latin/Czech text. */
const GLYPH_NAMES: Record<string, string> = {
	space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$", percent: "%", ampersand: "&",
	quotesingle: "'", parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",", hyphen: "-",
	period: ".", slash: "/", zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
	seven: "7", eight: "8", nine: "9", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">",
	question: "?", at: "@", bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^",
	underscore: "_", grave: "`", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~",
	Euro: "€", bullet: "•", ellipsis: "…", endash: "–", emdash: "—", quoteleft: "‘", quoteright: "’",
	quotedblleft: "“", quotedblright: "”", guilsinglleft: "‹", guilsinglright: "›", guillemotleft: "«",
	guillemotright: "»", nbspace: " ", copyright: "©", registered: "®", trademark: "™", degree: "°",
	plusminus: "±", multiply: "×", divide: "÷", minus: "−", Agrave: "À", Aacute: "Á", Acircumflex: "Â",
	Atilde: "Ã", Adieresis: "Ä", Aring: "Å", AE: "Æ", Ccedilla: "Ç", Egrave: "È", Eacute: "É",
	Ecircumflex: "Ê", Edieresis: "Ë", Igrave: "Ì", Iacute: "Í", Icircumflex: "Î", Idieresis: "Ï",
	Eth: "Ð", Ntilde: "Ñ", Ograve: "Ò", Oacute: "Ó", Ocircumflex: "Ô", Otilde: "Õ", Odieresis: "Ö",
	Oslash: "Ø", Ugrave: "Ù", Uacute: "Ú", Ucircumflex: "Û", Udieresis: "Ü", Yacute: "Ý", Thorn: "Þ",
	germandbls: "ß", agrave: "à", aacute: "á", acircumflex: "â", atilde: "ã", adieresis: "ä", aring: "å",
	ae: "æ", ccedilla: "ç", egrave: "è", eacute: "é", ecircumflex: "ê", edieresis: "ë", igrave: "ì",
	iacute: "í", icircumflex: "î", idieresis: "ï", eth: "ð", ntilde: "ñ", ograve: "ò", oacute: "ó",
	ocircumflex: "ô", otilde: "õ", odieresis: "ö", oslash: "ø", ugrave: "ù", uacute: "ú",
	ucircumflex: "û", udieresis: "ü", yacute: "ý", thorn: "þ", ydieresis: "ÿ",
	Acute: "´", breve: "˘", caron: "ˇ", cedilla: "¸", circumflex: "ˆ", dieresis: "¨", dotaccent: "˙",
	hungarumlaut: "˝", macron: "¯", ogonek: "˛", ring: "˚", tilde: "˜",
	Amacron: "Ā", amacron: "ā", Abreve: "Ă", abreve: "ă", Aogonek: "Ą", aogonek: "ą",
	Cacute: "Ć", cacute: "ć", Ccaron: "Č", ccaron: "č", Dcaron: "Ď", dcaron: "ď", Ecaron: "Ě",
	ecaron: "ě", Eogonek: "Ę", eogonek: "ę", Gbreve: "Ğ", gbreve: "ğ", Idotaccent: "İ", dotlessi: "ı",
	Lacute: "Ĺ", lacute: "ĺ", Lcaron: "Ľ", lcaron: "ľ", Lslash: "Ł", lslash: "ł", Nacute: "Ń",
	nacute: "ń", Ncaron: "Ň", ncaron: "ň", Ohungarumlaut: "Ő", ohungarumlaut: "ő", Racute: "Ŕ",
	racute: "ŕ", Rcaron: "Ř", rcaron: "ř", Sacute: "Ś", sacute: "ś", Scaron: "Š", scaron: "š",
	Scedilla: "Ş", scedilla: "ş", Tcaron: "Ť", tcaron: "ť", Uring: "Ů", uring: "ů",
	Uhungarumlaut: "Ű", uhungarumlaut: "ű", Ydieresis: "Ÿ", Zacute: "Ź", zacute: "ź",
	Zcaron: "Ž", zcaron: "ž", Zdotaccent: "Ż", zdotaccent: "ż", OE: "Œ", oe: "œ", Scircumflex: "Ŝ",
};

function glyphNameToUnicode(name: string): string {
	const base = name.split(".")[0]!;
	if (GLYPH_NAMES[base]) return GLYPH_NAMES[base]!;
	if (/^[A-Za-z]$/.test(base)) return base;
	const uni = /^uni([0-9A-Fa-f]{4})$/.exec(base) ?? /^u([0-9A-Fa-f]{4,6})$/.exec(base);
	if (uni) return safeCodePoint(Number.parseInt(uni[1]!, 16));
	return "";
}

type FontDecoder = { decode: (bytes: Uint8Array) => string };

function utf16be(bytes: Uint8Array): string {
	let text = "";
	for (let index = 0; index + 1 < bytes.length; index += 2) {
		text += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
	}
	return text;
}

/** Parses a ToUnicode CMap into a code → unicode map plus the code byte length. */
function parseToUnicode(cmap: string): { map: Map<number, string>; codeBytes: number } {
	const map = new Map<number, string>();
	let codeBytes = 1;
	for (const match of cmap.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*begincodespacerange/g)) {
		codeBytes = Math.max(codeBytes, match[1]!.length / 2);
	}
	const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
	for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
		for (const pair of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
			codeBytes = Math.max(codeBytes, pair[1]!.length / 2);
			map.set(Number.parseInt(pair[1]!, 16), utf16be(hexBytes(pair[2]!)));
		}
	}
	for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
		for (const range of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
			const from = Number.parseInt(range[1]!, 16);
			const to = Number.parseInt(range[2]!, 16);
			codeBytes = Math.max(codeBytes, range[1]!.length / 2);
			if (to - from > 65_536) continue;
			if (range[4]) {
				const start = hexBytes(range[4]);
				for (let code = from; code <= to; code += 1) {
					const bytes = Uint8Array.from(start);
					let carry = code - from;
					for (let at = bytes.length - 1; at >= 0 && carry > 0; at -= 1) {
						const sum = bytes[at]! + (carry & 0xff);
						bytes[at] = sum & 0xff;
						carry = (carry >> 8) + (sum >> 8);
					}
					map.set(code, utf16be(bytes));
				}
			} else if (range[5]) {
				const targets = [...range[5].matchAll(/<([0-9A-Fa-f]+)>/g)];
				targets.forEach((target, offset) => {
					if (from + offset <= to) map.set(from + offset, utf16be(hexBytes(target[1]!)));
				});
			}
		}
	}
	return { map, codeBytes: Math.min(4, codeBytes) };
}

type PdfLib = typeof import("@cantoo/pdf-lib");
/** Structural stand-ins: pdf-lib dict/context constructors are not public. */
type PdfDictLike = {
	get(key: object): unknown;
	entries(): [{ decodeText(): string }, unknown][];
};
type PdfContextLike = { lookup(ref: never): unknown };

function fontDecoder(pdf: PdfLib, context: PdfContextLike, fontObject: unknown): FontDecoder {
	const fallback: FontDecoder = { decode: (bytes) => [...bytes].map(winAnsiChar).join("") };
	try {
		const font = context.lookup(fontObject as never) as PdfDictLike | undefined;
		if (!font || typeof font.get !== "function") return fallback;
		const name = (key: string) => {
			const value = font.get(pdf.PDFName.of(key));
			return value instanceof pdf.PDFName ? value.decodeText() : null;
		};
		const baseFont = name("BaseFont") ?? "";
		if (/Symbol|ZapfDingbats/i.test(baseFont)) return { decode: () => "" };
		const subtype = name("Subtype") ?? "";
		const toUnicodeRef = font.get(pdf.PDFName.of("ToUnicode"));
		if (toUnicodeRef) {
			const stream = context.lookup(toUnicodeRef as never);
			if (stream instanceof pdf.PDFRawStream) {
				const cmap = new TextDecoder("latin1").decode(pdf.decodePDFRawStream(stream).decode());
				const { map, codeBytes } = parseToUnicode(cmap);
				if (map.size) {
					return {
						decode: (bytes) => {
							let text = "";
							for (let index = 0; index + codeBytes <= bytes.length; index += codeBytes) {
								let code = 0;
								for (let at = 0; at < codeBytes; at += 1) code = (code << 8) | bytes[index + at]!;
								text += map.get(code) ?? "";
							}
							return text;
						},
					};
				}
			}
		}
		if (subtype === "Type0") {
			// CID font without ToUnicode: codes are often Unicode directly, but
			// just as often glyph ids. Keep the text only when it reads printable.
			return {
				decode: (bytes) => {
					const text = utf16be(bytes);
					const printable = [...text].filter((char) => char >= " " && char !== "\uFFFD").length;
					return text.length && printable / text.length >= 0.9 ? text : "";
				},
			};
		}
		// Simple font: encoding name or Differences over a base encoding.
		const encoding = context.lookup(font.get(pdf.PDFName.of("Encoding")) as never);
		const table: string[] = Array.from({ length: 256 }, (_, byte) => winAnsiChar(byte));
		if (encoding instanceof pdf.PDFDict) {
			const differences = context.lookup(encoding.get(pdf.PDFName.of("Differences")) as never);
			if (differences instanceof pdf.PDFArray) {
				let code = 0;
				for (const item of differences.asArray()) {
					if (item instanceof pdf.PDFNumber) code = item.asNumber();
					else if (item instanceof pdf.PDFName) {
						if (code >= 0 && code < 256) table[code] = glyphNameToUnicode(item.decodeText());
						code += 1;
					}
				}
			}
		}
		return { decode: (bytes) => [...bytes].map((byte) => table[byte] ?? "").join("") };
	} catch {
		return fallback;
	}
}

type PdfOperand = { kind: "string"; bytes: Uint8Array } | { kind: "number"; value: number } | { kind: "name"; value: string } | { kind: "array"; items: PdfOperand[] };

/** Interprets one page content stream into text lines. */
function pdfContentText(content: Uint8Array, fonts: Map<string, FontDecoder>): string {
	const source = new TextDecoder("latin1").decode(content);
	const lines: string[] = [];
	let line = "";
	let font: FontDecoder | null = null;
	let lastY: number | null = null;
	const newline = () => {
		if (line.trim()) lines.push(line.replace(/[ \t]+$/g, ""));
		line = "";
	};
	const show = (bytes: Uint8Array) => {
		line += (font ?? { decode: (input: Uint8Array) => [...input].map(winAnsiChar).join("") }).decode(bytes);
	};
	const operands: PdfOperand[] = [];
	let index = 0;
	const skipSpace = () => {
		while (index < source.length && " \t\r\n\f\0".includes(source[index]!)) index += 1;
		if (source[index] === "%") {
			while (index < source.length && source[index] !== "\n") index += 1;
			skipSpace();
		}
	};
	const readString = (): Uint8Array => {
		// Literal string starting at "("; handles nesting and escapes.
		index += 1;
		const bytes: number[] = [];
		let depth = 1;
		while (index < source.length && depth > 0) {
			const char = source[index]!;
			index += 1;
			if (char === "\\") {
				const next = source[index] ?? "";
				if ("nrtbf".includes(next)) {
					bytes.push({ n: 10, r: 13, t: 9, b: 8, f: 12 }[next as "n"]!);
					index += 1;
				} else if (next === "(" || next === ")" || next === "\\") {
					bytes.push(next.charCodeAt(0));
					index += 1;
				} else if (/[0-7]/.test(next)) {
					let octal = next;
					index += 1;
					for (let extra = 0; extra < 2 && /[0-7]/.test(source[index] ?? ""); extra += 1) {
						octal += source[index];
						index += 1;
					}
					bytes.push(Number.parseInt(octal, 8) & 0xff);
				} else if (next === "\r" || next === "\n") {
					while (source[index] === "\r" || source[index] === "\n") index += 1;
				} else if (next) {
					bytes.push(next.charCodeAt(0) & 0xff);
					index += 1;
				}
			} else if (char === "(") {
				depth += 1;
				bytes.push(0x28);
			} else if (char === ")") {
				depth -= 1;
				if (depth > 0) bytes.push(0x29);
			} else {
				bytes.push(char.charCodeAt(0) & 0xff);
			}
		}
		return Uint8Array.from(bytes);
	};
	const readHexString = (): Uint8Array => {
		index += 1;
		let hex = "";
		while (index < source.length && source[index] !== ">") {
			if (/[0-9A-Fa-f]/.test(source[index]!)) hex += source[index];
			index += 1;
		}
		index += 1;
		if (hex.length % 2) hex += "0";
		return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
	};
	const readArray = (): PdfOperand => {
		index += 1;
		const items: PdfOperand[] = [];
		for (;;) {
			skipSpace();
			if (index >= source.length) break;
			const char = source[index]!;
			if (char === "]") {
				index += 1;
				break;
			}
			if (char === "(") items.push({ kind: "string", bytes: readString() });
			else if (char === "<" && source[index + 1] !== "<") items.push({ kind: "string", bytes: readHexString() });
			else {
				const token = /^[^\s[\]<>()/%]+/.exec(source.slice(index))?.[0] ?? "";
				if (!token) {
					index += 1;
					continue;
				}
				index += token.length;
				const value = Number(token);
				if (Number.isFinite(value)) items.push({ kind: "number", value });
			}
		}
		return { kind: "array", items };
	};
	const numberAt = (at: number) => {
		const operand = operands[at];
		return operand?.kind === "number" ? operand.value : 0;
	};
	const stringAt = (at: number) => {
		const operand = operands[at];
		return operand?.kind === "string" ? operand.bytes : null;
	};
	while (index < source.length) {
		skipSpace();
		if (index >= source.length) break;
		const char = source[index]!;
		if (char === "(") {
			operands.push({ kind: "string", bytes: readString() });
			continue;
		}
		if (char === "<" && source[index + 1] !== "<") {
			operands.push({ kind: "string", bytes: readHexString() });
			continue;
		}
		if (char === "[") {
			operands.push(readArray());
			continue;
		}
		if (char === "/") {
			const token = /^\/([^\s[\]<>()/%]+)/.exec(source.slice(index))?.[1] ?? "";
			operands.push({ kind: "name", value: token.replace(/#([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))) });
			index += token.length + 1;
			continue;
		}
		const token = /^[^\s[\]<>()/%]+/.exec(source.slice(index))?.[0] ?? "";
		if (!token) {
			// Inline image data and other binary runs: skip the byte.
			index += 1;
			continue;
		}
		index += token.length;
		const numeric = Number(token);
		if (Number.isFinite(numeric) && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) {
			operands.push({ kind: "number", value: numeric });
			continue;
		}
		// An operator: apply the ones that carry text, then clear operands.
		switch (token) {
			case "Tf": {
				const nameOperand = operands[0];
				if (nameOperand?.kind === "name") font = fonts.get(nameOperand.value) ?? font;
				break;
			}
			case "Tj": {
				const bytes = stringAt(0);
				if (bytes) show(bytes);
				break;
			}
			case "TJ": {
				const array = operands[0];
				if (array?.kind === "array") {
					for (const item of array.items) {
						if (item.kind === "string") show(item.bytes);
						// Large negative kerning adjustment = a word gap.
						else if (item.kind === "number" && item.value < -200 && line && !line.endsWith(" ")) line += " ";
					}
				}
				break;
			}
			case "'":
			case '"': {
				newline();
				const bytes = stringAt(operands.length - 1);
				if (bytes) show(bytes);
				break;
			}
			case "Td":
			case "TD": {
				if (numberAt(1) !== 0) newline();
				else if (Math.abs(numberAt(0)) > 1 && line && !line.endsWith(" ")) line += " ";
				break;
			}
			case "T*":
				newline();
				break;
			case "Tm": {
				const y = numberAt(5);
				if (lastY !== null && Math.abs(y - lastY) > 1) newline();
				lastY = y;
				break;
			}
			case "ET":
				newline();
				lastY = null;
				break;
			default:
				break;
		}
		operands.length = 0;
	}
	newline();
	return lines.join("\n");
}

/**
 * Extracts a PDF's text layer, page by page, joined with form feeds so the
 * RAG chunker labels sections "strana N" for citations. Null when the file is
 * not a readable PDF or has no text layer (scan, encryption we cannot open).
 */
export async function pdfText(bytes: Uint8Array, maxChars: number): Promise<BinaryFileText | null> {
	let pdf: PdfLib;
	try {
		pdf = await import("@cantoo/pdf-lib");
	} catch {
		return null;
	}
	let document;
	try {
		document = await pdf.PDFDocument.load(bytes, { ignoreEncryption: true });
	} catch {
		return null;
	}
	const context = document.context;
	const budget = new TextBudget(maxChars);
	const pages = document.getPages().slice(0, MAX_PDF_PAGES);
	let anyText = false;
	for (const [pageIndex, page] of pages.entries()) {
		// Resources may be inherited from the Pages tree.
		let resources: PdfDictLike | undefined;
		let node: PdfDictLike | undefined = page.node as unknown as PdfDictLike;
		for (let hops = 0; node && hops < 10 && !resources; hops += 1) {
			const found = context.lookup(node.get(pdf.PDFName.of("Resources")) as never);
			if (found instanceof pdf.PDFDict) resources = found;
			else node = context.lookup(node.get(pdf.PDFName.of("Parent")) as never) as PdfDictLike | undefined;
		}
		const fonts = new Map<string, FontDecoder>();
		const fontDict = resources ? context.lookup(resources.get(pdf.PDFName.of("Font")) as never) : undefined;
		if (fontDict instanceof pdf.PDFDict) {
			for (const [key, value] of fontDict.entries()) {
				fonts.set(key.decodeText(), fontDecoder(pdf, context, value));
			}
		}
		const contents = context.lookup(page.node.Contents() as never);
		const streams = contents instanceof pdf.PDFArray ? contents.asArray() : [page.node.Contents()];
		const pageParts: string[] = [];
		for (const ref of streams) {
			const stream = context.lookup(ref as never);
			if (stream instanceof pdf.PDFRawStream) {
				try {
					pageParts.push(pdfContentText(pdf.decodePDFRawStream(stream).decode(), fonts));
				} catch {
					// One undecodable stream (unsupported filter) must not lose the rest.
				}
			}
		}
		const pageText = pageParts.join("\n").trim();
		const printable = [...pageText].filter((char) => char >= " " || char === "\n" || char === "\t").length;
		const usable = pageText && printable / Math.max(1, pageText.length) >= 0.85 ? pageText : "";
		if (usable) anyText = true;
		// Keep the form-feed page structure even for blank pages so page
		// numbers in citations match the real document.
		if (!budget.add(`${pageIndex > 0 ? "\f" : ""}${usable}`)) break;
	}
	if (!anyText) return null;
	const result = budget.result();
	return result.text.trim() ? result : null;
}

/* ------------------------------------------------------------------ dispatch */

export type BinaryKind = "pdf" | "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "rtf";

export function isZipBytes(bytes: Uint8Array): boolean {
	return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function isOleBytes(bytes: Uint8Array): boolean {
	return bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

export function isPdfBytes(bytes: Uint8Array): boolean {
	return bytes.length > 5 && new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
}

/** Extracts text for one binary kind; null when unreadable. */
export async function binaryFileText(kind: BinaryKind, bytes: Uint8Array, maxChars: number): Promise<BinaryFileText | null> {
	try {
		switch (kind) {
			case "pdf":
				return await pdfText(bytes, maxChars);
			case "docx":
				return await docxText(bytes, maxChars);
			case "xlsx":
				return await xlsxText(bytes, maxChars);
			case "pptx":
				return await pptxText(bytes, maxChars);
			case "odt":
			case "odp":
				return await odfText(bytes, maxChars, false);
			case "ods":
				return await odfText(bytes, maxChars, true);
			case "rtf":
				return rtfText(bytes, maxChars);
		}
	} catch {
		return null;
	}
}
