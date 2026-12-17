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

/** Removes every mention of one file (used by the chip's remove button). */
export function removeFileMention(text: string, id: string): string {
	const token = fileMentionToken(id);
	return text
		.split(token)
		.join("")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/^[ \t]+|[ \t]+$/g, "");
}
