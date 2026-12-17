import { htmlToReadableText } from "@/lib/email/reply-content-utils";
import { classifyDriveFile, extractSlidesFromPptx } from "@/lib/workspace/files";
import { binaryFileText, isOleBytes, isPdfBytes, isZipBytes, type BinaryKind } from "./binary-file-text";

/*
 * Turning a Drive file's stored bytes into text the assistant can read. Docs are stored as HTML,
 * Sheets as a Univer workbook JSON, Slides as PPTX; plain-text files pass through. Binary files go
 * through binary-file-text.ts: PDF (page by page, form-feed separated for citations) and the zipped
 * Office/OpenDocument formats (docx/xlsx/pptx, odt/ods/odp) plus RTF. Legacy OLE binaries
 * (.doc/.xls/.ppt), images and scans without a text layer are reported as unreadable instead of
 * being guessed at. Capped, so the tool around it only deals with permissions and storage.
 */

export const DRIVE_FILE_TEXT_CHARS = 24_000;

export type DriveFileText = {
	kind: "doc" | "sheet" | "slide" | "text" | "pdf";
	text: string;
	truncated: boolean;
};

function cap(text: string, maxChars = DRIVE_FILE_TEXT_CHARS): { text: string; truncated: boolean } {
	const trimmed = text.replace(/\n{3,}/g, "\n\n").trim();
	return trimmed.length > maxChars
		? { text: trimmed.slice(0, maxChars), truncated: true }
		: { text: trimmed, truncated: false };
}

type SheetCell = { v?: unknown; f?: string };

/** One sheet as tab-separated rows, formulas kept next to their cached value. */
function sheetToText(name: string, cellData: Record<string, Record<string, SheetCell>> | undefined): string {
	if (!cellData) return "";
	const rows = Object.keys(cellData).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
	const lines: string[] = [];
	for (const row of rows.slice(0, 500)) {
		const cols = cellData[String(row)] ?? {};
		const colIndexes = Object.keys(cols).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
		if (!colIndexes.length) continue;
		const maxCol = Math.min(colIndexes[colIndexes.length - 1]!, 51);
		const cells: string[] = [];
		for (let col = 0; col <= maxCol; col += 1) {
			const cell = cols[String(col)];
			if (!cell) {
				cells.push("");
				continue;
			}
			const value = cell.v === undefined || cell.v === null ? "" : String(cell.v);
			cells.push(cell.f ? (value ? `${value} (${cell.f})` : cell.f) : value);
		}
		while (cells.length && cells[cells.length - 1] === "") cells.pop();
		if (cells.some(Boolean)) lines.push(cells.join("\t"));
	}
	return lines.length ? `Sheet: ${name}\n${lines.join("\n")}` : "";
}

export function workbookToText(content: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		return "";
	}
	if (!parsed || typeof parsed !== "object") return "";
	const workbook = parsed as { sheetOrder?: unknown; sheets?: Record<string, { name?: unknown; cellData?: Record<string, Record<string, SheetCell>> }> };
	const sheets = workbook.sheets ?? {};
	const order = Array.isArray(workbook.sheetOrder)
		? workbook.sheetOrder.filter((id): id is string => typeof id === "string" && id in sheets)
		: Object.keys(sheets);
	return order
		.map((id) => sheetToText(typeof sheets[id]?.name === "string" ? sheets[id]!.name as string : id, sheets[id]?.cellData))
		.filter(Boolean)
		.join("\n\n");
}

const TEXTUAL = /^(text\/|application\/(json|xml|x-yaml|yaml|csv|markdown))/i;

/** Which binary extractor a file needs, by extension/MIME; magic bytes have the last word. */
function binaryKindFor(name: string, contentType: string, bytes: Uint8Array): BinaryKind | null {
	const lower = name.toLowerCase();
	const ct = contentType.toLowerCase();
	if (ct === "application/pdf" || lower.endsWith(".pdf")) return isPdfBytes(bytes) ? "pdf" : null;
	if (!isZipBytes(bytes)) {
		if (lower.endsWith(".rtf") || ct.includes("rtf")) return "rtf";
		return null;
	}
	if (lower.endsWith(".docx") || ct.includes("wordprocessingml")) return "docx";
	if (lower.endsWith(".xlsx") || ct.includes("spreadsheetml")) return "xlsx";
	if (lower.endsWith(".pptx") || ct.includes("presentationml")) return "pptx";
	if (lower.endsWith(".odt") || ct.includes("opendocument.text")) return "odt";
	if (lower.endsWith(".ods") || ct.includes("opendocument.spreadsheet")) return "ods";
	if (lower.endsWith(".odp") || ct.includes("opendocument.presentation")) return "odp";
	return null;
}

const BINARY_RESULT_KIND: Record<BinaryKind, DriveFileText["kind"]> = {
	pdf: "pdf", docx: "doc", odt: "doc", rtf: "doc", xlsx: "sheet", ods: "sheet", pptx: "slide", odp: "slide",
};

/** Extracts readable text, or null when this file kind has none the assistant may use. */
/** `maxChars` lets the document index read past the assistant's per-file cap; chunking bounds the prompt instead. */
export async function driveFileText(name: string, contentType: string, bytes: Uint8Array, maxChars = DRIVE_FILE_TEXT_CHARS): Promise<DriveFileText | null> {
	const kind = classifyDriveFile(name, contentType);
	if (kind === "slide" && isZipBytes(bytes)) {
		const slides = extractSlidesFromPptx(bytes, name);
		// A lone title with no body is the extractor's fallback for files it cannot read
		// (e.g. a third-party compressed PPTX): fall through to the generic OOXML reader.
		if (!(slides.length === 1 && !slides[0]!.body.trim() && !slides[0]!.notes.trim())) {
			const text = slides
				.map((slide, index) => [`Slide ${index + 1}: ${slide.title}`, slide.body, slide.notes ? `Notes: ${slide.notes}` : ""].filter(Boolean).join("\n"))
				.join("\n\n");
			if (text.trim()) return { kind, ...cap(text, maxChars) };
		}
	}
	// Binary formats (PDF, zipped Office/OpenDocument, RTF) before any text decoding:
	// decoding their bytes as UTF-8 would hand the model garbage.
	const binaryKind = binaryKindFor(name, contentType, bytes);
	if (binaryKind) {
		const extracted = await binaryFileText(binaryKind, bytes, maxChars);
		if (!extracted) return null;
		// PDF page breaks (form feeds) must survive for page citations, so no cap() normalising there.
		return binaryKind === "pdf"
			? { kind: "pdf", text: extracted.text, truncated: extracted.truncated }
			: { kind: BINARY_RESULT_KIND[binaryKind], ...cap(extracted.text, maxChars), truncated: extracted.truncated };
	}
	// Legacy OLE Office (.doc/.xls/.ppt) has no extractor; never decode it as text.
	if (isOleBytes(bytes)) return null;
	if (kind === "slide") return null;
	const content = new TextDecoder().decode(bytes);
	if (kind === "sheet") {
		// CSV imports stay CSV; the native sheet format is the Univer JSON.
		const text = content.trimStart().startsWith("{") ? workbookToText(content) : content;
		return text.trim() ? { kind, ...cap(text, maxChars) } : null;
	}
	if (kind === "doc") {
		const text = /<\/?[a-z][^>]*>/i.test(content) ? htmlToReadableText(content) : content;
		return text.trim() ? { kind, ...cap(text, maxChars) } : null;
	}
	if (TEXTUAL.test(contentType) || /\.(txt|md|csv|json|xml|ya?ml|log)$/i.test(name)) {
		return content.trim() ? { kind: "text", ...cap(content, maxChars) } : null;
	}
	return null;
}
