import type { ImportedKeepNote } from "./takeout-keep-types";

/** The Keep API's limits; longer values are cut, never refused. */
const MAX_TITLE = 200;
const MAX_CONTENT = 20_000;
const MAX_LABELS = 20;
const MAX_LABEL = 40;

/** Google Keep's colors onto the six the Keep API knows, nearest first; anything else is the default. */
const COLORS: Record<string, ImportedKeepNote["color"]> = {
	DEFAULT: "default",
	YELLOW: "yellow",
	ORANGE: "yellow",
	BROWN: "yellow",
	BLUE: "blue",
	CERULEAN: "blue",
	GREEN: "green",
	TEAL: "green",
	PINK: "pink",
	RED: "pink",
	PURPLE: "purple",
	GRAY: "default",
	GREY: "default",
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a parsed JSON value is shaped like a Keep Takeout note: it carries text or a checklist, or enough of the
 * note fields (an attachment-only note has neither) that it cannot be some other product's JSON.
 */
export function isKeepNoteShape(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (typeof value.textContent === "string" || Array.isArray(value.listContent)) return true;
	const known = [
		typeof value.title === "string",
		Array.isArray(value.labels),
		typeof value.color === "string",
		typeof value.isPinned === "boolean",
		typeof value.isArchived === "boolean",
		typeof value.isTrashed === "boolean",
		typeof value.createdTimestampUsec === "number",
		typeof value.userEditedTimestampUsec === "number",
		Array.isArray(value.attachments),
	];
	return known.filter(Boolean).length >= 3;
}

/** A Takeout microsecond timestamp as epoch milliseconds; null when absent or not a positive number. */
function timestampMs(value: unknown): number | null {
	const usec = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
	if (typeof usec !== "number" || !Number.isFinite(usec) || usec <= 0) return null;
	return Math.floor(usec / 1000);
}

function parseLabels(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const labels: string[] = [];
	for (const item of value) {
		const raw = isRecord(item) ? item.name : item;
		if (typeof raw !== "string") continue;
		const label = raw.trim().slice(0, MAX_LABEL).trim();
		if (label && !labels.includes(label)) labels.push(label);
		if (labels.length >= MAX_LABELS) break;
	}
	return labels;
}

/** The note body: the text, then the checklist as markdown lines the Keep UI reads back as a checklist. */
function parseContent(note: Record<string, unknown>): string {
	const parts: string[] = [];
	if (typeof note.textContent === "string" && note.textContent.trim()) parts.push(note.textContent);
	if (Array.isArray(note.listContent)) {
		const lines: string[] = [];
		for (const item of note.listContent) {
			if (!isRecord(item) || typeof item.text !== "string") continue;
			const text = item.text.replace(/\s*\n\s*/g, " ").trim();
			if (text) lines.push(`- [${item.isChecked === true ? "x" : " "}] ${text}`);
		}
		if (lines.length) parts.push(lines.join("\n"));
	}
	return parts.join("\n").slice(0, MAX_CONTENT);
}

/**
 * One Keep Takeout note file (`Takeout/Keep/<title>.json`) as an importable note, or null when the text is not
 * JSON or not shaped like a note. Attachments are not carried over; everything else is trimmed to the Keep
 * API's limits instead of failing.
 */
export function parseKeepNote(text: string): ImportedKeepNote | null {
	let value: unknown;
	try {
		value = JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
	if (!isKeepNoteShape(value) || !isRecord(value)) return null;
	const color = typeof value.color === "string" ? COLORS[value.color.trim().toUpperCase()] : undefined;
	return {
		title: (typeof value.title === "string" ? value.title : "").slice(0, MAX_TITLE),
		content: parseContent(value),
		color: color ?? "default",
		pinned: value.isPinned === true,
		archived: value.isArchived === true,
		trashed: value.isTrashed === true,
		labels: parseLabels(value.labels),
		createdAt: timestampMs(value.createdTimestampUsec),
		updatedAt: timestampMs(value.userEditedTimestampUsec),
	};
}
