/**
 * Review primitives shared by the workspace editors: anchored comments,
 * @mentions, find/replace matching, suggestions and a human-readable
 * word-level diff for version history.
 *
 * Pure and dependency-free so the same code runs in the browser (Docs UI),
 * on the server (comment/suggestion APIs, version diff) and in tests.
 * Nothing here knows about storage or the collab/save pipeline.
 */

// ---------------------------------------------------------------------------
// Comment anchors
// ---------------------------------------------------------------------------

/**
 * Where a comment thread is pinned. `text` anchors carry the quoted
 * selection plus surrounding context so the editor can re-find the passage
 * after edits; `cell`/`slide` anchors address Sheets/Slides locations
 * (their capture UI can adopt the same model without an API change).
 */
export type CommentAnchor =
	| { kind: "document" }
	| { kind: "text"; quote: string; prefix?: string; suffix?: string; from?: number; to?: number }
	| { kind: "cell"; sheet?: string; cell: string; quote?: string }
	| { kind: "slide"; slideId?: string; slideIndex: number; quote?: string };

const MAX_QUOTE = 500;
const MAX_CONTEXT = 120;

function cleanString(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = Array.from(value.replace(/\s+/g, " ").trim()).slice(0, max).join("");
	return trimmed || undefined;
}

/** Validates untrusted anchor JSON (API input / stored column). */
export function sanitizeAnchor(value: unknown): CommentAnchor | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	switch (raw.kind) {
		case "document":
			return { kind: "document" };
		case "text": {
			const quote = cleanString(raw.quote, MAX_QUOTE);
			if (!quote) return null;
			const from = typeof raw.from === "number" && Number.isFinite(raw.from) ? Math.max(0, Math.floor(raw.from)) : undefined;
			const to = typeof raw.to === "number" && Number.isFinite(raw.to) ? Math.max(0, Math.floor(raw.to)) : undefined;
			return {
				kind: "text",
				quote,
				prefix: cleanString(raw.prefix, MAX_CONTEXT),
				suffix: cleanString(raw.suffix, MAX_CONTEXT),
				...(from !== undefined && to !== undefined && to > from ? { from, to } : {}),
			};
		}
		case "cell": {
			const cell = cleanString(raw.cell, 32);
			if (!cell || !/^[A-Za-z]{1,3}[0-9]{1,7}(:[A-Za-z]{1,3}[0-9]{1,7})?$/.test(cell)) return null;
			return { kind: "cell", sheet: cleanString(raw.sheet, 120), cell: cell.toUpperCase(), quote: cleanString(raw.quote, MAX_QUOTE) };
		}
		case "slide": {
			const slideIndex = typeof raw.slideIndex === "number" && Number.isFinite(raw.slideIndex)
				? Math.max(0, Math.floor(raw.slideIndex))
				: null;
			if (slideIndex === null) return null;
			return {
				kind: "slide",
				slideId: cleanString(raw.slideId, 128),
				slideIndex,
				quote: cleanString(raw.quote, MAX_QUOTE),
			};
		}
		default:
			return null;
	}
}

/** Short human label for an anchor chip, e.g. `„citovaný text“`, `List1!B3`, `#4`. */
export function anchorLabel(anchor: CommentAnchor | null | undefined): string | null {
	if (!anchor || anchor.kind === "document") return null;
	if (anchor.kind === "text") return anchor.quote;
	if (anchor.kind === "cell") return anchor.sheet ? `${anchor.sheet}!${anchor.cell}` : anchor.cell;
	return anchor.quote ? `#${anchor.slideIndex + 1} · ${anchor.quote}` : `#${anchor.slideIndex + 1}`;
}

// ---------------------------------------------------------------------------
// @mentions
// ---------------------------------------------------------------------------

/**
 * Mention tokens in a comment body: `@jan.novak@example.cz`, `@jan.novak`
 * or `@jan-novak`. Returned lower-cased, de-duplicated, without the `@`.
 * Resolution to actual users (who must already have access) is server-side.
 */
export function extractMentions(body: string): string[] {
	const found = new Set<string>();
	for (const match of body.matchAll(/(?:^|[\s(])@([\p{L}\p{N}][\p{L}\p{N}._+-]*(?:@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)?)/gu)) {
		const token = match[1]!.replace(/[._+-]+$/, "").toLowerCase();
		if (token.length >= 2) found.add(token);
	}
	return [...found].slice(0, 20);
}

/** Slug a display name the way the mention picker inserts it (`Jan Novák` -> `jan-novak`). */
export function mentionSlug(name: string): string {
	return name
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/**
 * Does a mention token address this person? Matches the full e-mail, the
 * e-mail local part, or the slugged display name.
 */
export function mentionMatchesPerson(token: string, person: { name: string; email: string }): boolean {
	const email = person.email.toLowerCase();
	if (token === email) return true;
	if (!token.includes("@") && token === email.split("@")[0]) return true;
	return token === mentionSlug(person.name);
}

// ---------------------------------------------------------------------------
// Plain-text extraction (for diffs / previews — never shown as JSON)
// ---------------------------------------------------------------------------

const HTML_ENTITIES: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};

export function decodeHtmlEntities(text: string): string {
	return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
		if (body.startsWith("#x") || body.startsWith("#X")) {
			const code = Number.parseInt(body.slice(2), 16);
			return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		if (body.startsWith("#")) {
			const code = Number.parseInt(body.slice(1), 10);
			return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		}
		return HTML_ENTITIES[body.toLowerCase()] ?? whole;
	});
}

/** HTML (the .opendocs format) -> readable plain text, blocks separated by blank lines. */
export function htmlToPlainText(html: string): string {
	const withoutNoise = html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|h[1-6]|li|tr|blockquote|pre|div|section|article)>/gi, "\n\n")
		.replace(/<\/t[dh]>/gi, "\t")
		.replace(/<[^>]+>/g, "");
	return decodeHtmlEntities(withoutNoise)
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

type UniverCell = { v?: unknown };
type UniverSheet = { name?: unknown; cellData?: Record<string, Record<string, UniverCell>> };

/** Univer workbook JSON (the .opensheets format) -> one readable block per sheet. */
export function sheetJsonToPlainText(jsonText: string): string | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(jsonText);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const workbook = parsed as { sheets?: Record<string, UniverSheet>; sheetOrder?: unknown };
	if (!workbook.sheets || typeof workbook.sheets !== "object") return null;
	const order = Array.isArray(workbook.sheetOrder)
		? workbook.sheetOrder.filter((id): id is string => typeof id === "string" && id in workbook.sheets!)
		: Object.keys(workbook.sheets);
	const blocks: string[] = [];
	for (const sheetId of order.length ? order : Object.keys(workbook.sheets)) {
		const sheet = workbook.sheets[sheetId];
		if (!sheet) continue;
		const lines: string[] = [];
		const rows = sheet.cellData ?? {};
		for (const rowKey of Object.keys(rows).sort((a, b) => Number(a) - Number(b))) {
			const cells = rows[rowKey] ?? {};
			const values = Object.keys(cells)
				.sort((a, b) => Number(a) - Number(b))
				.map((colKey) => {
					const value = cells[colKey]?.v;
					return value === null || value === undefined ? "" : String(value).trim();
				});
			while (values.length && values[values.length - 1] === "") values.pop();
			if (values.some(Boolean)) lines.push(values.join("\t"));
		}
		const name = typeof sheet.name === "string" && sheet.name.trim() ? sheet.name.trim() : null;
		blocks.push([name, ...lines].filter(Boolean).join("\n"));
	}
	return blocks.filter(Boolean).join("\n\n").trim();
}

export type ContentKindHint = "doc" | "sheet" | "slide" | "text" | null;

/**
 * Best-effort readable text for a stored workspace file. Returns null when
 * the content is binary/unknown — callers then say so instead of dumping
 * raw JSON or bytes at the user.
 */
export function contentToPlainText(content: string, kind: ContentKindHint): string | null {
	const trimmed = content.trim();
	if (!trimmed) return "";
	if (kind === "sheet" || (trimmed.startsWith("{") && trimmed.includes('"cellData"'))) {
		const sheetText = sheetJsonToPlainText(trimmed);
		if (sheetText !== null) return sheetText;
	}
	if (kind === "doc" || /^<(p|h[1-6]|ul|ol|table|blockquote|div)[\s>]/i.test(trimmed)) {
		return htmlToPlainText(content);
	}
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		// Unknown JSON: not human-readable, refuse rather than dump it.
		try {
			JSON.parse(trimmed);
			return null;
		} catch {
			return content.trim();
		}
	}
	// Binary guard: NUL / replacement-heavy content is not text.
	if (content.includes("\u0000")) return null;
	return content.trim();
}

// ---------------------------------------------------------------------------
// Human-readable word diff
// ---------------------------------------------------------------------------

export type DiffSegment = { type: "same" | "add" | "remove"; text: string };

export type TextDiff = {
	segments: DiffSegment[];
	addedWords: number;
	removedWords: number;
	changed: boolean;
	/** True when the texts were too large for a word diff and only counts are exact-ish. */
	approximate: boolean;
};

function tokenize(text: string): string[] {
	return text.split(/(\s+)/).filter((token) => token.length > 0);
}

function countWords(text: string): number {
	const trimmed = text.trim();
	return trimmed ? trimmed.split(/\s+/).length : 0;
}

/**
 * Word-level diff via LCS over word/whitespace tokens. Very large inputs
 * fall back to a paragraph-level diff so history stays responsive; the
 * result is flagged `approximate` in that case.
 */
export function diffText(before: string, after: string): TextDiff {
	if (before === after) {
		return { segments: before ? [{ type: "same", text: before }] : [], addedWords: 0, removedWords: 0, changed: false, approximate: false };
	}
	const beforeTokens = tokenize(before);
	const afterTokens = tokenize(after);
	const approximate = beforeTokens.length * afterTokens.length > 2_000_000;
	const a = approximate ? before.split(/\n{2,}/) : beforeTokens;
	const b = approximate ? after.split(/\n{2,}/) : afterTokens;
	const joiner = approximate ? "\n\n" : "";

	// LCS lengths table (rows = a).
	const width = b.length + 1;
	const lcs = new Uint32Array((a.length + 1) * width);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			lcs[i * width + j] = a[i] === b[j]
				? lcs[(i + 1) * width + j + 1]! + 1
				: Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
		}
	}
	const raw: DiffSegment[] = [];
	const push = (type: DiffSegment["type"], text: string) => {
		if (!text) return;
		const last = raw[raw.length - 1];
		if (last && last.type === type) last.text += text;
		else raw.push({ type, text });
	};
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			push("same", a[i]! + (approximate && i < a.length - 1 ? joiner : ""));
			i++;
			j++;
		} else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
			push("remove", a[i]! + (approximate ? joiner : ""));
			i++;
		} else {
			push("add", b[j]! + (approximate ? joiner : ""));
			j++;
		}
	}
	while (i < a.length) push("remove", a[i++]! + (approximate ? joiner : ""));
	while (j < b.length) push("add", b[j++]! + (approximate ? joiner : ""));

	let addedWords = 0;
	let removedWords = 0;
	for (const segment of raw) {
		if (segment.type === "add") addedWords += countWords(segment.text);
		if (segment.type === "remove") removedWords += countWords(segment.text);
	}
	return { segments: raw, addedWords, removedWords, changed: addedWords + removedWords > 0, approximate };
}

/**
 * Trims long unchanged runs around the changes so the history UI shows the
 * edited passages with a little context instead of the whole document.
 * `contextWords` of context are kept on each side; elided text becomes "…".
 */
export function trimDiffContext(segments: DiffSegment[], contextWords = 12): DiffSegment[] {
	if (!segments.some((segment) => segment.type !== "same")) return segments;
	return segments.map((segment, index) => {
		if (segment.type !== "same") return segment;
		const words = segment.text.split(/(\s+)/).filter(Boolean);
		const wordCount = words.filter((word) => word.trim()).length;
		if (wordCount <= contextWords * 2 + 4) return segment;
		const isFirst = index === 0;
		const isLast = index === segments.length - 1;
		const takeWords = (list: string[], count: number, fromEnd: boolean) => {
			const out: string[] = [];
			let seen = 0;
			const iterable = fromEnd ? [...list].reverse() : list;
			for (const token of iterable) {
				if (seen >= count && token.trim()) break;
				out.push(token);
				if (token.trim()) seen++;
			}
			return (fromEnd ? out.reverse() : out).join("");
		};
		if (isFirst) return { type: "same", text: `…${takeWords(words, contextWords, true)}` };
		if (isLast) return { type: "same", text: `${takeWords(words, contextWords, false)}…` };
		return { type: "same", text: `${takeWords(words, contextWords, false)} … ${takeWords(words, contextWords, true)}` };
	});
}

// ---------------------------------------------------------------------------
// Find / replace matching
// ---------------------------------------------------------------------------

export type FindOptions = { caseSensitive?: boolean; wholeWord?: boolean };
export type TextRange = { from: number; to: number };

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** All non-overlapping match ranges of `query` in `text`. */
export function findMatches(text: string, query: string, options: FindOptions = {}): TextRange[] {
	if (!query) return [];
	const pattern = options.wholeWord
		? `(?<![\\p{L}\\p{N}_])${escapeRegExp(query)}(?![\\p{L}\\p{N}_])`
		: escapeRegExp(query);
	const regex = new RegExp(pattern, options.caseSensitive ? "gu" : "giu");
	const ranges: TextRange[] = [];
	for (const match of text.matchAll(regex)) {
		if (match.index === undefined || match[0].length === 0) continue;
		ranges.push({ from: match.index, to: match.index + match[0].length });
		if (ranges.length >= 2000) break;
	}
	return ranges;
}

export function replaceAllInText(
	text: string,
	query: string,
	replacement: string,
	options: FindOptions = {},
): { text: string; count: number } {
	const ranges = findMatches(text, query, options);
	if (ranges.length === 0) return { text, count: 0 };
	let out = "";
	let cursor = 0;
	for (const range of ranges) {
		out += text.slice(cursor, range.from) + replacement;
		cursor = range.to;
	}
	return { text: out + text.slice(cursor), count: ranges.length };
}

// ---------------------------------------------------------------------------
// Suggestions (suggesting mode)
// ---------------------------------------------------------------------------

export type SuggestionStatus = "pending" | "accepted" | "rejected";

export type Suggestion = {
	id: string;
	authorName: string;
	/** Text the suggestion replaces; empty means a pure insertion. */
	original: string;
	/** Proposed text; empty means a deletion. */
	replacement: string;
	anchor: CommentAnchor | null;
	status: SuggestionStatus;
	createdAt: number;
	canDecide?: boolean;
	canEditOwn?: boolean;
};

/**
 * Applies an accepted suggestion to plain text. The original passage must
 * still exist verbatim (first occurrence, preferring one near the anchor
 * context); otherwise the suggestion is stale and must not be applied
 * blindly. Pure insertions need an anchor quote to land after.
 */
export function applySuggestionToText(
	text: string,
	suggestion: { original: string; replacement: string; anchor?: CommentAnchor | null },
): { ok: true; text: string } | { ok: false; reason: "stale" } {
	const { original, replacement } = suggestion;
	if (original) {
		const ranges = findMatches(text, original, { caseSensitive: true });
		if (ranges.length === 0) return { ok: false, reason: "stale" };
		let chosen = ranges[0]!;
		const prefix = suggestion.anchor?.kind === "text" ? suggestion.anchor.prefix : undefined;
		if (prefix && ranges.length > 1) {
			const withContext = ranges.find((range) => text.slice(Math.max(0, range.from - prefix.length - 1), range.from).includes(prefix));
			if (withContext) chosen = withContext;
		}
		return { ok: true, text: text.slice(0, chosen.from) + replacement + text.slice(chosen.to) };
	}
	const quote = suggestion.anchor?.kind === "text" ? suggestion.anchor.quote : undefined;
	if (!quote) return { ok: false, reason: "stale" };
	const ranges = findMatches(text, quote, { caseSensitive: true });
	if (ranges.length === 0) return { ok: false, reason: "stale" };
	const at = ranges[0]!.to;
	return { ok: true, text: text.slice(0, at) + replacement + text.slice(at) };
}
