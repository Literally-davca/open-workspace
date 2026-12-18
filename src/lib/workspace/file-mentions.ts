/**
 * File mentions in plain-text bodies (chat messages, comments, …).
 *
 * A mention is stored as the token `@[file:<driveItemId>]` — deliberately
 * WITHOUT the file name. The name and link are resolved per viewer through
 * /api/workspace/file-mentions, which checks the viewer's Drive access, so a
 * reader without access never learns the name of a file they cannot open
 * (they see a neutral "no access" chip instead). The token also cannot be
 * mistaken for a person mention: extractMentions() requires `@` followed by
 * a letter/digit, and here `[` follows.
 */

export type FileMentionSegment =
	| { type: "text"; text: string }
	| { type: "file"; id: string };

/** Drive item ids are opaque; keep the accepted charset tight and bounded. */
const FILE_MENTION_PATTERN = /@\[file:([A-Za-z0-9][A-Za-z0-9._-]{0,127})\]/g;

export function fileMentionToken(id: string): string {
	return `@[file:${id}]`;
}

export function parseFileMentions(text: string): FileMentionSegment[] {
	const segments: FileMentionSegment[] = [];
	let last = 0;
	for (const match of text.matchAll(FILE_MENTION_PATTERN)) {
		const start = match.index;
		if (start > last) segments.push({ type: "text", text: text.slice(last, start) });
		segments.push({ type: "file", id: match[1]! });
		last = start + match[0].length;
	}
	if (last < text.length) segments.push({ type: "text", text: text.slice(last) });
	return segments;
}

export function extractFileMentionIds(text: string): string[] {
	const ids = new Set<string>();
	for (const match of text.matchAll(FILE_MENTION_PATTERN)) ids.add(match[1]!);
	return [...ids].slice(0, 50);
}

export type MentionQuery = {
	/** Index of the `@` that opened the picker. */
	start: number;
	/** Text typed after `@` up to the caret (may be empty). */
	query: string;
};

/**
 * Detects an in-progress `@query` right before the caret. The `@` must start
 * the text or follow whitespace / an opening bracket, so e-mail addresses
 * (`jan@example.cz`) and file tokens never open the picker. The query itself
 * may not contain whitespace or `@`/`[`/`]`.
 */
export function detectMentionQuery(text: string, caret: number): MentionQuery | null {
	const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
	const match = /(?:^|[\s(])@([^\s@[\]]*)$/u.exec(before);
	if (!match) return null;
	const query = match[1]!;
	// A query that looks like an e-mail local part being completed is still a
	// file search until a dot-TLD appears; keep it simple and let Esc dismiss.
	return { start: before.length - query.length - 1, query };
}

/** Replaces the `@query` at `start..caret` with the file token plus a space. */
export function insertFileMention(
	text: string,
	start: number,
	caret: number,
	id: string,
): { text: string; caret: number } {
	const token = `${fileMentionToken(id)} `;
	const next = text.slice(0, start) + token + text.slice(caret);
	return { text: next, caret: start + token.length };
}

// ---------------------------------------------------------------------------
// Display form for inputs: the raw token must never be visible while typing.
// The input shows `@<file name>`; edits are mapped back onto the raw text,
// with a mention behaving atomically (deleting part of its label deletes
// the whole token, typing inside it replaces it).
// ---------------------------------------------------------------------------

export type MentionDisplaySegment = {
	type: "text" | "file";
	/** File id, for file segments. */
	id?: string;
	display: string;
	rawStart: number;
	rawEnd: number;
	displayStart: number;
	displayEnd: number;
};

export function mentionDisplaySegments(
	text: string,
	labelForId: (id: string) => string,
): MentionDisplaySegment[] {
	const segments: MentionDisplaySegment[] = [];
	let raw = 0;
	let display = 0;
	for (const segment of parseFileMentions(text)) {
		if (segment.type === "text") {
			segments.push({
				type: "text",
				display: segment.text,
				rawStart: raw,
				rawEnd: raw + segment.text.length,
				displayStart: display,
				displayEnd: display + segment.text.length,
			});
			raw += segment.text.length;
			display += segment.text.length;
		} else {
			const label = `@${labelForId(segment.id)}`;
			const token = fileMentionToken(segment.id);
			segments.push({
				type: "file",
				id: segment.id,
				display: label,
				rawStart: raw,
				rawEnd: raw + token.length,
				displayStart: display,
				displayEnd: display + label.length,
			});
			raw += token.length;
			display += label.length;
		}
	}
	return segments;
}

export function mentionDisplayText(text: string, labelForId: (id: string) => string): string {
	return mentionDisplaySegments(text, labelForId).map((segment) => segment.display).join("");
}

/** Raw offset for a caret in the display text; inside a label it snaps after the token. */
export function rawOffsetForDisplayOffset(segments: MentionDisplaySegment[], offset: number): number {
	for (const segment of segments) {
		if (offset < segment.displayStart) break;
		if (offset <= segment.displayEnd) {
			if (segment.type === "file") {
				return offset === segment.displayStart ? segment.rawStart : segment.rawEnd;
			}
			return segment.rawStart + (offset - segment.displayStart);
		}
	}
	const last = segments[segments.length - 1];
	return last ? last.rawEnd : 0;
}

/**
 * Applies one input edit (old display value -> new display value) to the raw
 * text. Returns the new raw text and the raw caret after the edit.
 */
export function applyMentionDisplayEdit(
	raw: string,
	labelForId: (id: string) => string,
	nextDisplay: string,
): { text: string; rawCaret: number } {
	const segments = mentionDisplaySegments(raw, labelForId);
	const oldDisplay = segments.map((segment) => segment.display).join("");
	let prefix = 0;
	while (
		prefix < oldDisplay.length &&
		prefix < nextDisplay.length &&
		oldDisplay[prefix] === nextDisplay[prefix]
	) prefix += 1;
	let suffix = 0;
	while (
		suffix < oldDisplay.length - prefix &&
		suffix < nextDisplay.length - prefix &&
		oldDisplay[oldDisplay.length - 1 - suffix] === nextDisplay[nextDisplay.length - 1 - suffix]
	) suffix += 1;
	const editStart = prefix;
	const editEnd = oldDisplay.length - suffix;
	const inserted = nextDisplay.slice(prefix, nextDisplay.length - suffix);

	let rawStart = rawOffsetForDisplayOffset(segments, editStart);
	let rawEnd = rawOffsetForDisplayOffset(segments, editEnd);
	// An edit touching any part of a mention label removes the whole token.
	for (const segment of segments) {
		if (segment.type !== "file") continue;
		const overlaps = editStart === editEnd
			? editStart > segment.displayStart && editStart < segment.displayEnd
			: editStart < segment.displayEnd && editEnd > segment.displayStart;
		if (overlaps) {
			rawStart = Math.min(rawStart, segment.rawStart);
			rawEnd = Math.max(rawEnd, segment.rawEnd);
		}
	}
	if (rawEnd < rawStart) rawEnd = rawStart;
	return {
		text: raw.slice(0, rawStart) + inserted + raw.slice(rawEnd),
		rawCaret: rawStart + inserted.length,
	};
}

/** Removes every mention of one file (used by the chip's remove button). */
export function removeFileMention(text: string, id: string): string {
	const token = fileMentionToken(id);
	return text
		.split(token)
		.join("")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/^[ \t]+|[ \t]+$/g, "");
}
