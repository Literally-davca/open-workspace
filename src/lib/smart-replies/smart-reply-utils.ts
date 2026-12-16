import type { SmartReplyInput } from "./types";

/** How many one-tap suggestions the reader shows, like Gmail's smart reply. */
export const SMART_REPLY_COUNT = 3;
/** A suggestion is a starting point the user edits, so it stays short. */
export const SMART_REPLY_MAX_CHARS = 500;
/** Body text sent to the provider; the tail of a long thread adds cost, not signal. */
export const SMART_REPLY_MAX_BODY_CHARS = 6_000;

export function smartReplySystemPrompt(): string {
	return [
		"You write short reply suggestions for an email the user received.",
		`Return exactly ${SMART_REPLY_COUNT} different replies the user could send as-is or edit,`,
		"each one or two sentences, in the same language as the incoming email.",
		"Make them genuinely different in intent (for example accept, decline or ask for more detail)",
		"when the email allows it; never invent facts, dates, prices or commitments the email does not support.",
		"Do not include a greeting line with the sender's name, a subject, or a signature.",
		'Answer with JSON only, in this shape: {"replies": ["...", "...", "..."]}',
	].join(" ");
}

export function buildSmartReplyPrompt(input: SmartReplyInput): string {
	const body = input.bodyText.trim().slice(0, SMART_REPLY_MAX_BODY_CHARS);
	const lines = [
		`From: ${input.fromAddr}`,
		`Subject: ${input.subject?.trim() || "(no subject)"}`,
		"",
		body,
	];
	if (input.language) lines.push("", `(The user's interface language is ${input.language}; still reply in the email's language.)`);
	return lines.join("\n");
}

function cleanSuggestion(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const text = value
		.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^["„“”'](.*)["“”']$/, "$1")
		.trim();
	if (!text) return null;
	return text.length > SMART_REPLY_MAX_CHARS ? `${text.slice(0, SMART_REPLY_MAX_CHARS - 1).trimEnd()}…` : text;
}

/**
 * Parses the provider's answer into at most {@link SMART_REPLY_COUNT} distinct
 * suggestions. Accepts the requested JSON shape, a bare JSON array, or — when a
 * model ignores the format — one suggestion per line.
 */
export function parseSmartReplies(raw: string): string[] {
	const text = raw.trim();
	let candidates: unknown[] = [];
	let parsedJson = false;
	const jsonStart = text.search(/[[{]/);
	if (jsonStart >= 0) {
		try {
			const parsed: unknown = JSON.parse(text.slice(jsonStart, Math.max(text.lastIndexOf("}"), text.lastIndexOf("]")) + 1));
			parsedJson = true;
			if (Array.isArray(parsed)) candidates = parsed;
			else if (parsed && typeof parsed === "object" && Array.isArray((parsed as { replies?: unknown }).replies)) {
				candidates = (parsed as { replies: unknown[] }).replies;
			}
		} catch {
			candidates = [];
		}
	}
	// A JSON answer without replies is a miss, not a suggestion to show verbatim.
	if (!parsedJson && candidates.length === 0) candidates = text.split(/\r?\n/);
	const seen = new Set<string>();
	const replies: string[] = [];
	for (const candidate of candidates) {
		const cleaned = cleanSuggestion(candidate);
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		replies.push(cleaned);
		if (replies.length === SMART_REPLY_COUNT) break;
	}
	return replies;
}
