import {
	degrees,
	PDFDocument,
	PDFName,
	PDFNumber,
	PDFRawStream,
	rgb,
	StandardFonts,
	TextRenderingMode,
	type PDFPage,
} from "@cantoo/pdf-lib";

/**
 * Client-side PDF tools (iLovePDF-style). Everything here runs on raw bytes in
 * the browser: files never leave the device. Rendering (PDF -> image/text,
 * OCR) lives in pdf-render.ts because it needs pdf.js and a canvas.
 */

export type PdfInput = { bytes: Uint8Array; password?: string };
export type PdfOutput = { name: string; bytes: Uint8Array };

const load = (input: PdfInput) =>
	PDFDocument.load(input.bytes, input.password !== undefined ? { password: input.password } : undefined);

/** True when the file needs a password before anything can read it. */
export async function pdfNeedsPassword(bytes: Uint8Array): Promise<boolean> {
	try {
		await PDFDocument.load(bytes);
		return false;
	} catch {
		const doc = await PDFDocument.load(bytes, { ignoreEncryption: true }).catch(() => null);
		return !!doc?.isEncrypted;
	}
}

export type PdfInfo = {
	pageCount: number;
	title?: string;
	author?: string;
	subject?: string;
	keywords?: string;
	encrypted: boolean;
};

export async function pdfInfo(input: PdfInput): Promise<PdfInfo> {
	const doc = await load(input);
	return {
		pageCount: doc.getPageCount(),
		title: doc.getTitle(),
		author: doc.getAuthor(),
		subject: doc.getSubject(),
		keywords: doc.getKeywords(),
		encrypted: doc.isEncrypted,
	};
}

/**
 * Parses "1-3, 5, 8-" style ranges into sorted unique 0-based page indexes.
 * Throws on anything malformed or out of bounds so the UI can show it.
 */
export function parsePageRanges(input: string, pageCount: number): number[] {
	const text = input.trim();
	if (!text) throw new Error("Enter page numbers, e.g. 1-3, 5");
	const pages = new Set<number>();
	for (const part of text.split(",")) {
		const match = part.trim().match(/^(\d+)?\s*(?:-\s*(\d+)?)?$/);
		if (!match || (match[1] === undefined && match[2] === undefined)) {
			throw new Error(`Invalid page range: "${part.trim()}"`);
		}
		const hasDash = part.includes("-");
		const from = match[1] === undefined ? 1 : Number(match[1]);
		const to = !hasDash ? from : match[2] === undefined ? pageCount : Number(match[2]);
		if (from < 1 || to < from || to > pageCount) {
			throw new Error(`Page range "${part.trim()}" is outside 1-${pageCount}`);
		}
		for (let page = from; page <= to; page += 1) pages.add(page - 1);
	}
	return [...pages].sort((a, b) => a - b);
}

/** Splits "1-3,5" into one index list per comma part (for split-by-range). */
export function parsePageRangeGroups(input: string, pageCount: number): number[][] {
	return input
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => parsePageRanges(part, pageCount));
}

async function copyInto(target: PDFDocument, source: PDFDocument, indexes: number[]): Promise<void> {
	const pages = await target.copyPages(source, indexes);
	for (const page of pages) target.addPage(page);
}

function copyMetadata(from: PDFDocument, to: PDFDocument): void {
	const title = from.getTitle();
	if (title) to.setTitle(title);
	const author = from.getAuthor();
	if (author) to.setAuthor(author);
	const subject = from.getSubject();
	if (subject) to.setSubject(subject);
	const keywords = from.getKeywords();
	if (keywords) to.setKeywords(keywords.split(/[;,]/).map((k) => k.trim()).filter(Boolean));
}

export async function mergePdfs(inputs: PdfInput[]): Promise<Uint8Array> {
	if (inputs.length < 2) throw new Error("Pick at least two PDF files to merge");
	const out = await PDFDocument.create();
	for (const input of inputs) {
		const doc = await load(input);
		await copyInto(out, doc, doc.getPageIndices());
	}
	return out.save();
}

export type SplitMode =
	| { kind: "ranges"; ranges: string }
	| { kind: "each" }
	| { kind: "extract"; ranges: string };

export async function splitPdf(input: PdfInput, baseName: string, mode: SplitMode): Promise<PdfOutput[]> {
	const doc = await load(input);
	const count = doc.getPageCount();
	const groups =
		mode.kind === "each"
			? doc.getPageIndices().map((index) => [index])
			: mode.kind === "ranges"
				? parsePageRangeGroups(mode.ranges, count)
				: [parsePageRanges(mode.ranges, count)];
	if (groups.length === 0) throw new Error("Enter page numbers, e.g. 1-3, 5");
	const outputs: PdfOutput[] = [];
	for (const group of groups) {
		const out = await PDFDocument.create();
		await copyInto(out, doc, group);
		copyMetadata(doc, out);
		const label =
			group.length === 1 ? `p${group[0] + 1}` : `p${group[0] + 1}-${group[group.length - 1] + 1}`;
		outputs.push({
			name: groups.length === 1 ? `${baseName}-extract.pdf` : `${baseName}-${label}.pdf`,
			bytes: await out.save(),
		});
	}
	return outputs;
}

/** Reorders and/or drops pages: `order` is the new sequence of 0-based indexes. */
export async function reorderPages(input: PdfInput, order: number[]): Promise<Uint8Array> {
	const doc = await load(input);
	if (order.length === 0) throw new Error("Keep at least one page");
	for (const index of order) {
		if (!Number.isInteger(index) || index < 0 || index >= doc.getPageCount()) {
			throw new Error(`Page ${index + 1} does not exist`);
		}
	}
	const out = await PDFDocument.create();
	await copyInto(out, doc, order);
	copyMetadata(doc, out);
	return out.save();
}

export async function rotatePdf(input: PdfInput, angle: 90 | 180 | 270, pages?: string): Promise<Uint8Array> {
	const doc = await load(input);
	const indexes = pages?.trim() ? parsePageRanges(pages, doc.getPageCount()) : doc.getPageIndices();
	for (const index of indexes) {
		const page = doc.getPage(index);
		page.setRotation(degrees((page.getRotation().angle + angle) % 360));
	}
	return doc.save();
}

const WIN_ANSI_FALLBACK: Record<string, string> = {
	"ě": "e", "š": "s", "č": "c", "ř": "r", "ž": "z", "ů": "u", "ň": "n", "ď": "d", "ť": "t", "ľ": "l", "ĺ": "l", "ŕ": "r", "ô": "o",
	"Ě": "E", "Š": "S", "Č": "C", "Ř": "R", "Ž": "Z", "Ů": "U", "Ň": "N", "Ď": "D", "Ť": "T", "Ľ": "L", "Ĺ": "L", "Ŕ": "R", "Ô": "O",
	"„": '"', "“": '"', "‚": "'", "‘": "'", "–": "-", "—": "-", "…": "...", " ": " ",
};

/**
 * Standard PDF fonts only cover WinAnsi, so text drawn directly loses Czech
 * diacritics. The UI renders watermark/signature text through a canvas into a
 * PNG instead (full Unicode); this fallback covers plain-text drawing.
 */
export function toWinAnsiText(text: string): string {
	return [...text]
		.map((char) => WIN_ANSI_FALLBACK[char] ?? (char.codePointAt(0)! <= 0xff ? char : ""))
		.join("");
}

export type StampOptions = {
	/** 0-based pages; default all. */
	pages?: number[];
	opacity?: number;
	/** Stamp width as a fraction of page width. Default 0.6. */
	widthFraction?: number;
	rotation?: number;
	/** Anchor: center (watermark) or a corner with margin. Default center. */
	position?: "center" | "bottom-right" | "bottom-left" | "top-right" | "top-left";
	margin?: number;
};

/** Stamps a PNG (watermark text rendered by the UI, a signature, a logo) onto pages. */
export async function stampImage(input: PdfInput, png: Uint8Array, options: StampOptions = {}): Promise<Uint8Array> {
	const doc = await load(input);
	const image = await doc.embedPng(png);
	const indexes = options.pages ?? doc.getPageIndices();
	const margin = options.margin ?? 36;
	for (const index of indexes) {
		const page = doc.getPage(index);
		const { width, height } = page.getSize();
		const stampWidth = width * (options.widthFraction ?? 0.6);
		const stampHeight = stampWidth * (image.height / image.width);
		const position = options.position ?? "center";
		const x =
			position === "center"
				? (width - stampWidth) / 2
				: position.endsWith("right")
					? width - stampWidth - margin
					: margin;
		const y =
			position === "center"
				? (height - stampHeight) / 2
				: position.startsWith("top")
					? height - stampHeight - margin
					: margin;
		page.drawImage(image, {
			x,
			y,
			width: stampWidth,
			height: stampHeight,
			opacity: options.opacity ?? 1,
			rotate: degrees(options.rotation ?? 0),
		});
	}
	return doc.save();
}

export type WatermarkTextOptions = {
	opacity?: number;
	size?: number;
	rotation?: number;
	color?: [number, number, number];
	pages?: string;
};

/** Text watermark drawn with a standard font (see toWinAnsiText for limits). */
export async function addWatermarkText(
	input: PdfInput,
	text: string,
	options: WatermarkTextOptions = {},
): Promise<Uint8Array> {
	const doc = await load(input);
	const font = await doc.embedFont(StandardFonts.HelveticaBold);
	const label = toWinAnsiText(text.trim());
	if (!label) throw new Error("Enter watermark text");
	const size = options.size ?? 48;
	const [r, g, b] = options.color ?? [0.6, 0.6, 0.6];
	const indexes = options.pages?.trim()
		? parsePageRanges(options.pages, doc.getPageCount())
		: doc.getPageIndices();
	for (const index of indexes) {
		const page = doc.getPage(index);
		const { width, height } = page.getSize();
		const textWidth = font.widthOfTextAtSize(label, size);
		page.drawText(label, {
			x: (width - textWidth) / 2,
			y: height / 2,
			size,
			font,
			color: rgb(r, g, b),
			opacity: options.opacity ?? 0.35,
			rotate: degrees(options.rotation ?? 45),
		});
	}
	return doc.save();
}

export type PageNumberOptions = {
	position?: "bottom-center" | "bottom-right" | "bottom-left" | "top-center" | "top-right" | "top-left";
	/** e.g. "{n}" or "{n} / {total}". */
	format?: string;
	startAt?: number;
	skipFirstPage?: boolean;
	size?: number;
};

export async function addPageNumbers(input: PdfInput, options: PageNumberOptions = {}): Promise<Uint8Array> {
	const doc = await load(input);
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const size = options.size ?? 11;
	const total = doc.getPageCount();
	const format = options.format?.trim() || "{n}";
	const position = options.position ?? "bottom-center";
	doc.getPages().forEach((page, index) => {
		if (options.skipFirstPage && index === 0) return;
		const label = format
			.replaceAll("{n}", String((options.startAt ?? 1) + index - (options.skipFirstPage ? 1 : 0)))
			.replaceAll("{total}", String(total - (options.skipFirstPage ? 1 : 0)));
		const { width, height } = page.getSize();
		const textWidth = font.widthOfTextAtSize(label, size);
		const x = position.endsWith("center")
			? (width - textWidth) / 2
			: position.endsWith("right")
				? width - textWidth - 36
				: 36;
		const y = position.startsWith("top") ? height - 36 : 28;
		page.drawText(label, { x, y, size, font, color: rgb(0.25, 0.25, 0.25) });
	});
	return doc.save();
}

export type ProtectOptions = {
	userPassword: string;
	ownerPassword?: string;
	permissions?: { printing?: boolean; copying?: boolean; modifying?: boolean };
};

/** AES-256 password protection. The owner password defaults to the user one. */
export async function protectPdf(input: PdfInput, options: ProtectOptions): Promise<Uint8Array> {
	if (!options.userPassword) throw new Error("Enter a password");
	const doc = await load(input);
	doc.encrypt({
		userPassword: options.userPassword,
		ownerPassword: options.ownerPassword || options.userPassword,
		permissions: {
			printing: options.permissions?.printing === false ? false : "highResolution",
			copying: options.permissions?.copying !== false,
			modifying: options.permissions?.modifying !== false,
			annotating: options.permissions?.modifying !== false,
			fillingForms: true,
			contentAccessibility: true,
			documentAssembly: options.permissions?.modifying !== false,
		},
	});
	return doc.save();
}

/**
 * Removes password protection. pdf-lib re-encrypts on save, so the pages are
 * copied into a fresh document; form fields and annotations do not survive.
 */
export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
	const doc = await PDFDocument.load(bytes, { password });
	const out = await PDFDocument.create();
	await copyInto(out, doc, doc.getPageIndices());
	copyMetadata(doc, out);
	return out.save();
}

export type CompressOptions = {
	/**
	 * Re-encodes an embedded JPEG at lower quality (the UI supplies a canvas
	 * implementation). Return null to keep the original image.
	 */
	recompressJpeg?: (jpeg: Uint8Array) => Promise<Uint8Array | null>;
	stripMetadata?: boolean;
};

export type CompressResult = { bytes: Uint8Array; originalSize: number; imagesRecompressed: number };

/**
 * Compression without a renderer: object streams + dropping thumbnails, and
 * optionally re-encoding embedded JPEGs. Already-optimized PDFs may barely
 * shrink; the caller should keep the original when the result is bigger.
 */
export async function compressPdf(input: PdfInput, options: CompressOptions = {}): Promise<CompressResult> {
	const doc = await load(input);
	let imagesRecompressed = 0;
	if (options.recompressJpeg) {
		for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
			if (!(object instanceof PDFRawStream)) continue;
			const dict = object.dict;
			const subtype = dict.lookup(PDFName.of("Subtype"));
			const filter = dict.lookup(PDFName.of("Filter"));
			const isJpeg =
				subtype?.toString() === "/Image" &&
				(filter?.toString() === "/DCTDecode" || filter?.toString().includes("DCTDecode"));
			if (!isJpeg) continue;
			const original = object.getContents();
			const recompressed = await options.recompressJpeg(original).catch(() => null);
			if (!recompressed || recompressed.length >= original.length) continue;
			const newDict = dict.clone(doc.context);
			newDict.set(PDFName.of("Length"), PDFNumber.of(recompressed.length));
			doc.context.assign(ref, PDFRawStream.of(newDict, recompressed));
			imagesRecompressed += 1;
		}
	}
	for (const page of doc.getPages()) {
		page.node.delete(PDFName.of("Thumb"));
	}
	if (options.stripMetadata) {
		doc.setTitle("");
		doc.setAuthor("");
		doc.setSubject("");
		doc.setKeywords([]);
		doc.catalog.delete(PDFName.of("Metadata"));
	}
	const bytes = await doc.save({ useObjectStreams: true });
	return { bytes, originalSize: input.bytes.length, imagesRecompressed };
}

export type ImageInput = { bytes: Uint8Array; type: "png" | "jpeg" };

/** One image per page, fitted onto A4 (or a page matching the image aspect). */
export async function imagesToPdf(
	images: ImageInput[],
	options: { pageSize?: "a4" | "fit"; orientation?: "auto" | "portrait" | "landscape" } = {},
): Promise<Uint8Array> {
	if (images.length === 0) throw new Error("Pick at least one image");
	const doc = await PDFDocument.create();
	for (const image of images) {
		const embedded = image.type === "png" ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
		if ((options.pageSize ?? "a4") === "fit") {
			const page = doc.addPage([embedded.width, embedded.height]);
			page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
			continue;
		}
		const landscape =
			options.orientation === "landscape" ||
			((options.orientation ?? "auto") === "auto" && embedded.width > embedded.height);
		const [pageWidth, pageHeight] = landscape ? [841.89, 595.28] : [595.28, 841.89];
		const margin = 36;
		const scale = Math.min((pageWidth - margin * 2) / embedded.width, (pageHeight - margin * 2) / embedded.height);
		const width = embedded.width * scale;
		const height = embedded.height * scale;
		const page = doc.addPage([pageWidth, pageHeight]);
		page.drawImage(embedded, { x: (pageWidth - width) / 2, y: (pageHeight - height) / 2, width, height });
	}
	return doc.save();
}

/** Plain text / Markdown source into a simple A4 PDF (WinAnsi text only). */
export async function textToPdf(text: string, title?: string): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	if (title) doc.setTitle(title);
	const font = await doc.embedFont(StandardFonts.Helvetica);
	const size = 11;
	const lineHeight = 15;
	const margin = 54;
	const pageWidth = 595.28;
	const pageHeight = 841.89;
	const maxWidth = pageWidth - margin * 2;
	let page: PDFPage = doc.addPage([pageWidth, pageHeight]);
	let y = pageHeight - margin;
	const newLine = () => {
		y -= lineHeight;
		if (y < margin) {
			page = doc.addPage([pageWidth, pageHeight]);
			y = pageHeight - margin;
		}
	};
	for (const rawLine of toWinAnsiText(text).split(/\r?\n/)) {
		const words = rawLine.split(/\s+/).filter(Boolean);
		if (words.length === 0) {
			newLine();
			continue;
		}
		let line = "";
		for (const word of words) {
			const candidate = line ? `${line} ${word}` : word;
			if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) {
				page.drawText(line, { x: margin, y, size, font });
				newLine();
				line = word;
			} else {
				line = candidate;
			}
		}
		if (line) {
			page.drawText(line, { x: margin, y, size, font });
			newLine();
		}
	}
	return doc.save();
}

export type EditOptions = {
	/** New page order (0-based); omitted keeps all pages as they are. */
	order?: number[];
	addText?: { page: number; text: string; x: number; y: number; size?: number; color?: [number, number, number] };
	metadata?: { title?: string; author?: string; subject?: string; keywords?: string };
};

/** Page reorder/delete, a text stamp and metadata edits in one pass. */
export async function editPdf(input: PdfInput, options: EditOptions): Promise<Uint8Array> {
	let bytes = input.bytes;
	if (options.order) {
		bytes = await reorderPages(input, options.order);
	}
	const doc = await PDFDocument.load(bytes);
	if (options.addText?.text.trim()) {
		const { page: pageIndex, text, x, y, size = 14, color = [0, 0, 0] } = options.addText;
		if (pageIndex < 0 || pageIndex >= doc.getPageCount()) throw new Error(`Page ${pageIndex + 1} does not exist`);
		const font = await doc.embedFont(StandardFonts.Helvetica);
		const page = doc.getPage(pageIndex);
		const { height } = page.getSize();
		toWinAnsiText(text)
			.split(/\r?\n/)
			.forEach((line, i) => {
				page.drawText(line, {
					x,
					y: height - y - i * size * 1.3,
					size,
					font,
					color: rgb(color[0], color[1], color[2]),
				});
			});
	}
	if (options.metadata) {
		const { title, author, subject, keywords } = options.metadata;
		if (title !== undefined) doc.setTitle(title);
		if (author !== undefined) doc.setAuthor(author);
		if (subject !== undefined) doc.setSubject(subject);
		if (keywords !== undefined) {
			doc.setKeywords(keywords.split(/[;,]/).map((k) => k.trim()).filter(Boolean));
		}
	}
	return doc.save();
}

export type OcrWord = { text: string; x: number; y: number; width: number; height: number };

/**
 * Adds an invisible text layer (OCR result) so the PDF becomes searchable.
 * Word boxes are in PDF points with a top-left origin, as OCR engines report.
 */
export async function addInvisibleTextLayer(
	input: PdfInput,
	pages: { words: OcrWord[] }[],
): Promise<Uint8Array> {
	const doc = await load(input);
	const font = await doc.embedFont(StandardFonts.Helvetica);
	pages.forEach(({ words }, index) => {
		if (index >= doc.getPageCount()) return;
		const page = doc.getPage(index);
		const { height: pageHeight } = page.getSize();
		for (const word of words) {
			const text = toWinAnsiText(word.text).trim();
			if (!text || word.height <= 0) continue;
			const size = Math.max(4, word.height);
			page.drawText(text, {
				x: word.x,
				y: pageHeight - word.y - word.height,
				size,
				font,
				renderMode: TextRenderingMode.Invisible,
			});
		}
	});
	return doc.save();
}
