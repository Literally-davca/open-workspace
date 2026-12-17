/**
 * E-book conversion primitives: EPUB reading/writing (ZIP + OPF, on top of
 * the local archive module) and FB2 reading. Parsing is regex-based over
 * the XML so it runs identically in the browser and in tests; only the
 * structural elements that decide reading order and metadata are read,
 * chapter markup passes through as-is (scripts/styles stripped).
 */
import { readZip, writeZip, type ArchiveEntry } from "./drive-convert-archive";

export type EbookChapter = { title: string; /** HTML fragment (body content). */ html: string };
export type Ebook = { title: string; author: string; chapters: EbookChapter[] };

const decoder = new TextDecoder();

export function decodeXmlEntities(value: string): string {
	return value
		.replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
		.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
		.replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&");
}

export function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function attributes(tag: string): Map<string, string> {
	const attrs = new Map<string, string>();
	for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		attrs.set(match[1]!.toLowerCase(), decodeXmlEntities(match[2] ?? match[3] ?? ""));
	}
	return attrs;
}

function firstTagText(xml: string, localName: string): string {
	const match = new RegExp(`<(?:[\\w-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${localName}>`, "i").exec(xml);
	return match ? decodeXmlEntities(match[1]!.replace(/<[^>]+>/g, "")).trim() : "";
}

/** Resolves `href` against the OPF's folder, dropping fragments and `..` that stay inside the book. */
function resolvePath(baseDir: string, href: string): string {
	const clean = decodeURIComponent(href.split("#")[0] ?? "");
	const parts = (baseDir ? baseDir.split("/") : []).concat(clean.split("/"));
	const out: string[] = [];
	for (const part of parts) {
		if (!part || part === ".") continue;
		if (part === "..") out.pop();
		else out.push(part);
	}
	return out.join("/");
}

function chapterFragment(xhtml: string): string {
	const body = /<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/i.exec(xhtml);
	return (body?.[1] ?? xhtml)
		.replace(/<script[\s\S]*?<\/script>/gi, "")
		.replace(/<style[\s\S]*?<\/style>/gi, "")
		.trim();
}

function chapterTitle(html: string, fallback: string): string {
	const heading = /<h[1-3](?:\s[^>]*)?>([\s\S]*?)<\/h[1-3]>/i.exec(html) ?? /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(html);
	const text = heading ? decodeXmlEntities(heading[1]!.replace(/<[^>]+>/g, "")).trim() : "";
	return text || fallback;
}

/** Reads an EPUB: container -> OPF -> spine order, metadata title/creator. */
export async function readEpub(bytes: Uint8Array): Promise<Ebook> {
	const entries = await readZip(bytes);
	const byName = new Map(entries.filter((entry) => !entry.directory).map((entry) => [entry.name, entry.data]));
	const container = byName.get("META-INF/container.xml");
	if (!container) throw new Error("Not an EPUB file (META-INF/container.xml missing)");
	const rootfile = /<rootfile\b[^>]*>/i.exec(decoder.decode(container));
	const opfPath = rootfile ? attributes(rootfile[0]).get("full-path") : undefined;
	if (!opfPath || !byName.has(opfPath)) throw new Error("Corrupt EPUB file (package document missing)");
	const opf = decoder.decode(byName.get(opfPath)!);
	const baseDir = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/")) : "";
	const manifest = new Map<string, { href: string; mediaType: string }>();
	for (const match of opf.matchAll(/<item\b[^>]*>/gi)) {
		const attrs = attributes(match[0]);
		if (attrs.get("id") && attrs.get("href")) {
			manifest.set(attrs.get("id")!, { href: attrs.get("href")!, mediaType: attrs.get("media-type") ?? "" });
		}
	}
	const spineIds = [...opf.matchAll(/<itemref\b[^>]*>/gi)]
		.map((match) => attributes(match[0]).get("idref"))
		.filter((id): id is string => Boolean(id));
	const chapters: EbookChapter[] = [];
	for (const id of spineIds) {
		const item = manifest.get(id);
		if (!item || !/x?html/i.test(item.mediaType)) continue;
		const data = byName.get(resolvePath(baseDir, item.href));
		if (!data) continue;
		const html = chapterFragment(decoder.decode(data));
		if (html) chapters.push({ title: chapterTitle(html, `Chapter ${chapters.length + 1}`), html });
	}
	if (chapters.length === 0) throw new Error("EPUB contains no readable chapters");
	return {
		title: firstTagText(opf, "title") || "Untitled",
		author: firstTagText(opf, "creator"),
		chapters,
	};
}

/**
 * Makes an HTML fragment safe inside XHTML chapters: void elements are
 * self-closed and named entities XML does not know become numeric/escaped.
 */
function xhtmlFragment(html: string): string {
	const named: Record<string, string> = {
		nbsp: "&#160;", copy: "&#169;", reg: "&#174;", trade: "&#8482;", hellip: "&#8230;",
		mdash: "&#8212;", ndash: "&#8211;", lsquo: "&#8216;", rsquo: "&#8217;",
		ldquo: "&#8220;", rdquo: "&#8221;", laquo: "&#171;", raquo: "&#187;", deg: "&#176;",
	};
	return html
		.replace(/&(\w+);/g, (whole, name: string) => named[name] ?? (["amp", "lt", "gt", "quot", "apos"].includes(name) ? whole : `&amp;${name};`))
		.replace(/<(br|hr|img|meta|link|input|col|wbr)(\s[^>]*?)?\/?>/gi, (_, tag: string, attrs: string | undefined) => `<${tag}${attrs ?? ""}/>`);

}

/** Builds an EPUB 3 file: stored `mimetype` first, OPF + nav + NCX for older readers. */
export async function writeEpub(book: Ebook): Promise<Uint8Array> {
	const encoder = new TextEncoder();
	const identifier = `urn:uuid:${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
	const chapters = book.chapters.length ? book.chapters : [{ title: book.title, html: "<p></p>" }];
	const manifestItems = chapters.map((_, i) => `<item id="chap${i + 1}" href="chap${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join("\n    ");
	const spineItems = chapters.map((_, i) => `<itemref idref="chap${i + 1}"/>`).join("\n    ");
	const navItems = chapters.map((chapter, i) => `<li><a href="chap${i + 1}.xhtml">${escapeXml(chapter.title)}</a></li>`).join("\n        ");
	const ncxItems = chapters.map((chapter, i) => `<navPoint id="nav${i + 1}" playOrder="${i + 1}"><navLabel><text>${escapeXml(chapter.title)}</text></navLabel><content src="chap${i + 1}.xhtml"/></navPoint>`).join("\n    ");
	const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
	const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${identifier}</dc:identifier>
    <dc:title>${escapeXml(book.title)}</dc:title>
    ${book.author ? `<dc:creator>${escapeXml(book.author)}</dc:creator>` : ""}
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    ${manifestItems}
  </manifest>
  <spine toc="ncx">
    ${spineItems}
  </spine>
</package>
`;
	const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`;
	const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${escapeXml(book.title)}</title></head>
<body><nav epub:type="toc"><h1>${escapeXml(book.title)}</h1><ol>
        ${navItems}
</ol></nav></body></html>
`;
	const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${identifier}"/></head>
  <docTitle><text>${escapeXml(book.title)}</text></docTitle>
  <navMap>
    ${ncxItems}
  </navMap>
</ncx>
`;
	const entry = (name: string, text: string): ArchiveEntry => ({ name, data: encoder.encode(text), directory: false });
	const entries: ArchiveEntry[] = [
		// Must be first and stored; writeZip stores small entries, and the
		// 20-byte mimetype is below its deflate threshold.
		entry("mimetype", "application/epub+zip"),
		entry("META-INF/container.xml", container),
		entry("OEBPS/content.opf", opf),
		entry("OEBPS/nav.xhtml", nav),
		entry("OEBPS/toc.ncx", ncx),
		...chapters.map((chapter, i) => entry(`OEBPS/chap${i + 1}.xhtml`,
			`<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(chapter.title)}</title></head>\n<body>\n${xhtmlFragment(chapter.html)}\n</body></html>\n`)),
	];
	return writeZip(entries);
}

/* -------------------------------------------------------------------- fb2 -- */

/** Minimal XML tree for FB2, whose sections nest too deep for regexes. */
type XmlNode = { tag: string; attrs: Map<string, string>; children: (XmlNode | string)[] };

function parseXml(xml: string): XmlNode {
	const root: XmlNode = { tag: "#root", attrs: new Map(), children: [] };
	const stack: XmlNode[] = [root];
	const pattern = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
	let match: RegExpExecArray | null;
	while ((match = pattern.exec(xml)) !== null) {
		const [, cdata, closing, tag, attrs, selfClosing, text] = match;
		if (cdata !== undefined) { stack[stack.length - 1]!.children.push(cdata); continue; }
		if (text !== undefined) { stack[stack.length - 1]!.children.push(decodeXmlEntities(text)); continue; }
		if (!tag) continue;
		const name = tag.toLowerCase();
		if (closing) {
			// Pop to the matching open tag; tolerate stray closers.
			for (let i = stack.length - 1; i > 0; i -= 1) {
				if (stack[i]!.tag === name) { stack.length = i; break; }
			}
			continue;
		}
		const node: XmlNode = { tag: name, attrs: attributes(attrs ?? ""), children: [] };
		stack[stack.length - 1]!.children.push(node);
		if (!selfClosing && !["empty-line", "image", "br"].includes(name)) stack.push(node);
	}
	return root;
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
	return node.children.find((child): child is XmlNode => typeof child !== "string" && child.tag === tag);
}

function nodeText(node: XmlNode): string {
	return node.children.map((child) => (typeof child === "string" ? child : nodeText(child))).join("").trim();
}

function fb2Inline(node: XmlNode): string {
	return node.children.map((child) => {
		if (typeof child === "string") return escapeXml(child);
		const inner = fb2Inline(child);
		switch (child.tag) {
			case "emphasis": return `<em>${inner}</em>`;
			case "strong": return `<strong>${inner}</strong>`;
			case "strikethrough": return `<s>${inner}</s>`;
			case "sub": return `<sub>${inner}</sub>`;
			case "sup": return `<sup>${inner}</sup>`;
			case "code": return `<code>${inner}</code>`;
			case "a": {
				const href = child.attrs.get("l:href") ?? child.attrs.get("href") ?? "";
				return href && !href.startsWith("#") ? `<a href="${escapeXml(href)}">${inner}</a>` : inner;
			}
			case "image": return "";
			default: return inner;
		}
	}).join("");
}

function fb2Blocks(node: XmlNode, depth: number): string {
	const blocks: string[] = [];
	for (const child of node.children) {
		if (typeof child === "string") continue;
		switch (child.tag) {
			case "section": blocks.push(fb2Blocks(child, depth + 1)); break;
			case "title": {
				const text = child.children
					.filter((part): part is XmlNode => typeof part !== "string" && part.tag === "p")
					.map((part) => fb2Inline(part)).join(" ") || escapeXml(nodeText(child));
				const level = Math.min(6, depth + 1);
				if (text) blocks.push(`<h${level}>${text}</h${level}>`);
				break;
			}
			case "subtitle": blocks.push(`<h3>${fb2Inline(child)}</h3>`); break;
			case "epigraph": case "cite": blocks.push(`<blockquote>${fb2Blocks(child, depth)}</blockquote>`); break;
			case "poem": case "stanza": {
				const lines: string[] = [];
				const collect = (inner: XmlNode) => {
					for (const part of inner.children) {
						if (typeof part === "string") continue;
						if (part.tag === "v") lines.push(fb2Inline(part));
						else if (part.tag === "title" || part.tag === "subtitle") lines.push(`<strong>${escapeXml(nodeText(part))}</strong>`);
						else collect(part);
					}
				};
				collect(child);
				if (lines.length) blocks.push(`<blockquote>${lines.join("<br>")}</blockquote>`);
				break;
			}
			case "p": blocks.push(`<p>${fb2Inline(child)}</p>`); break;
			case "text-author": blocks.push(`<p><em>${fb2Inline(child)}</em></p>`); break;
			case "annotation": blocks.push(fb2Blocks(child, depth)); break;
			default: break; // empty-line, image, table, binary: dropped
		}
	}
	return blocks.filter(Boolean).join("\n");
}

/** Reads an FB2 book (first `<body>`; embedded binaries/images are dropped). */
export function readFb2(bytes: Uint8Array): Ebook {
	const xml = decoder.decode(bytes);
	if (!/<FictionBook[\s>]/i.test(xml)) throw new Error("Not an FB2 file");
	const root = parseXml(xml);
	const book = findChild(root, "fictionbook") ?? root;
	const description = findChild(book, "description");
	const titleInfo = description ? findChild(description, "title-info") : undefined;
	const title = (titleInfo ? nodeText(findChild(titleInfo, "book-title") ?? { tag: "", attrs: new Map(), children: [] }) : "") || "Untitled";
	const authorNode = titleInfo ? findChild(titleInfo, "author") : undefined;
	const author = authorNode
		? ["first-name", "middle-name", "last-name"].map((tag) => {
			const part = findChild(authorNode, tag);
			return part ? nodeText(part) : "";
		}).filter(Boolean).join(" ")
		: "";
	const body = findChild(book, "body");
	if (!body) throw new Error("FB2 contains no readable text");
	const sections = body.children.filter((child): child is XmlNode => typeof child !== "string" && child.tag === "section");
	const chapters: EbookChapter[] = (sections.length > 1 ? sections : [body]).map((section, index) => {
		const html = fb2Blocks(section, sections.length > 1 ? 0 : 1);
		return { title: chapterTitle(html, index === 0 ? title : `Chapter ${index + 1}`), html };
	}).filter((chapter) => chapter.html.trim());
	if (chapters.length === 0) throw new Error("FB2 contains no readable text");
	return { title, author, chapters };
}
