/*
 * Drive full-text content search — pure core: settings, indexability,
 * diacritics-folded matching, ranking and snippets.
 *
 * This is the always-on counterpart of the opt-in RAG index (src/lib/rag):
 * every readable Drive file (PDF text layer, Office/OpenDocument, native
 * Docs/Sheets/Slides, plain text, and scanned PDFs/images when an OCR
 * profile is configured) gets one row in ep_drive_text_index, so Drive
 * search and Ctrl+K can match text *inside* files, not only names.
 * Permissions are never decided here — service.ts re-checks the Drive role
 * of every candidate on every query.
 */

import { normalizeForSearch, tokenize } from "@/lib/rag/core";

export { normalizeForSearch, tokenize };

export type DriveTextSettings = {
	/** Admin master switch. Off stops indexing and content search; the index is kept unless purged. */
	enabled: boolean;
	/** Files larger than this are skipped (never buffered whole for extraction). */
	maxFileBytes: number;
	/** Extracted-text ceiling per file; the tail beyond it is not indexed. */
	maxTextChars: number;
	/** May the indexer call the configured OCR chain (PaddleOCR -> Tesseract -> text layer)? */
	ocrEnabled: boolean;
	/** Files indexed per background sweep tick. */
	sweepBatch: number;
};

export const DEFAULT_DRIVE_TEXT_SETTINGS: DriveTextSettings = {
	enabled: true,
	maxFileBytes: 16 * 1024 * 1024,
	maxTextChars: 600_000,
	ocrEnabled: true,
	sweepBatch: 25,
};

const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
};

/** Admin input, clamped to the ranges the indexer can honour. */
export function normalizeDriveTextSettings(input: Partial<DriveTextSettings> | null | undefined): DriveTextSettings {
	const base = { ...DEFAULT_DRIVE_TEXT_SETTINGS, ...input };
	return {
		enabled: base.enabled !== false,
		maxFileBytes: clampInt(base.maxFileBytes, DEFAULT_DRIVE_TEXT_SETTINGS.maxFileBytes, 64 * 1024, 64 * 1024 * 1024),
		maxTextChars: clampInt(base.maxTextChars, DEFAULT_DRIVE_TEXT_SETTINGS.maxTextChars, 1_000, 2_000_000),
		ocrEnabled: base.ocrEnabled !== false,
		sweepBatch: clampInt(base.sweepBatch, DEFAULT_DRIVE_TEXT_SETTINGS.sweepBatch, 1, 200),
	};
}

/** Version identity of a Drive file; any content write bumps revision. */
export const driveTextVersionKey = (item: { revision: number; size: number; updatedAt: Date }) =>
	`${item.revision}:${item.size}:${item.updatedAt.getTime()}`;

const INDEXABLE_EXTENSIONS = new Set([
	"pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "rtf",
	"txt", "md", "markdown", "csv", "json", "xml", "yaml", "yml", "log", "html", "htm",
	"opendocs", "opensheets", "openslides", "epdoc", "epsheet",
	"png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff",
]);

/**
 * Cheap pre-filter so the sweep does not buffer binaries that can never
 * yield text (video, archives, executables). Extraction itself still has
 * the last word via magic bytes in driveFileText / extractGuardText.
 */
export function isIndexableDriveFile(name: string, contentType: string): boolean {
	const ct = (contentType || "").toLowerCase();
	if (ct.startsWith("text/") || ct.startsWith("image/")) return true;
	if (ct === "application/pdf" || ct === "application/json" || ct === "application/rtf") return true;
	if (ct.includes("officedocument") || ct.includes("opendocument") || ct.includes("msword") || ct.includes("ms-excel") || ct.includes("ms-powerpoint")) return true;
	const extension = name.toLowerCase().split(".").pop() ?? "";
	return INDEXABLE_EXTENSIONS.has(extension);
}

/** True for files whose only text can come from OCR (scans, photos). */
export function needsOcr(name: string, contentType: string): boolean {
	const ct = (contentType || "").toLowerCase();
	if (ct.startsWith("image/")) return true;
	return /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(name);
}

export type DriveTextHit = {
	itemId: string;
	name: string;
	contentType: string;
	ownerId: string;
	updatedAt: string;
	/** Where the indexed text came from: text-layer | office | ocr:<provider> | text | native … */
	source: string;
	snippet: string;
	score: number;
};

/**
 * Snippet around the first query-term occurrence. Matching is done on the
 * diacritics-folded text, but the snippet is cut from the original, so
 * "prilis" finds and shows "Příliš …". Folding is length-preserving for
 * precomposed Latin text, which keeps the offsets aligned.
 */
export function makeSnippet(text: string, query: string, radius = 90): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (!clean) return "";
	const terms = [...new Set(tokenize(query))].filter((term) => term.length >= 2);
	const folded = foldForSnippet(clean);
	let at = -1;
	let termLength = 0;
	for (const term of terms) {
		const index = folded.indexOf(term);
		if (index >= 0 && (at < 0 || index < at)) {
			at = index;
			termLength = term.length;
		}
	}
	if (at < 0) return clean.length > radius * 2 ? `${clean.slice(0, radius * 2)}…` : clean;
	const start = Math.max(0, at - radius);
	const end = Math.min(clean.length, at + termLength + radius);
	return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

/** Lowercase + strip diacritics, keeping one output char per input char where possible. */
export function foldForSnippet(text: string): string {
	let out = "";
	for (const char of text) {
		const folded = char.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
		out += folded.length === 1 ? folded : folded.slice(0, 1) || char.toLowerCase();
	}
	return out;
}

/**
 * Rank candidate rows for a query: every term present beats some terms,
 * more occurrences and a name match rank higher. Candidates come from a
 * LIKE prefilter on text_norm, so this only orders, never widens.
 */
export function rankDriveTextHits<T extends { name: string; textNorm: string }>(query: string, rows: T[]): (T & { score: number })[] {
	const terms = [...new Set(tokenize(query))].filter((term) => term.length >= 2);
	if (!terms.length) return [];
	return rows
		.map((row) => {
			const nameNorm = normalizeForSearch(row.name);
			let matched = 0;
			let occurrences = 0;
			for (const term of terms) {
				const count = row.textNorm.split(term).length - 1;
				if (count > 0 || nameNorm.includes(term)) matched += 1;
				occurrences += Math.min(count, 20);
				if (nameNorm.includes(term)) occurrences += 5;
			}
			const score = matched * 100 + occurrences;
			return { ...row, score, matched };
		})
		.filter((row) => row.matched > 0)
		.sort((a, b) => b.score - a.score)
		.map(({ matched: _matched, ...row }) => row as T & { score: number });
}
