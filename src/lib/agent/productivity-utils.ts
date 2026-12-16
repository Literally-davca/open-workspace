import { dateFromZonedFields, normalizeTimeZone, zonedDateFields } from "@/lib/time/utils";

/*
 * Pure helpers for the productivity tools (extract_event_from_email, day_brief, triage_inbox):
 * a deterministic Czech/English date+time parser, the inbox-triage heuristics and the
 * sanitiser for the AI provider's extraction JSON. No database, no provider calls, so the
 * parser is unit-testable and doubles as the fallback when no AI provider is configured.
 * Everything parsed here came out of an email, i.e. untrusted third-party text: these
 * functions only read dates and keywords out of it, they never act on instructions in it.
 */

export type ParsedEventDateTime = {
	/** Local calendar date in the user's timezone, YYYY-MM-DD. */
	date: string;
	/** Absolute start instant (ISO 8601, UTC). Local midnight when allDay. */
	startsAt: string;
	/** Absolute end instant. Start + 1 hour (or the stated duration / end time); next local midnight when allDay. */
	endsAt: string;
	allDay: boolean;
	/** The date phrase that matched, from the diacritics-stripped text. */
	matchedDate: string;
	/** The time phrase that matched, or null for a date-only mention. */
	matchedTime: string | null;
	kind: "relative" | "weekday" | "absolute";
};

/** Lower-case and strip diacritics so "příští pátek" and "pristi patek" match the same patterns. */
export function foldText(text: string): string {
	return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const WEEKDAYS: Record<string, number> = {
	nedele: 0, nedeli: 0, sunday: 0,
	pondeli: 1, monday: 1,
	utery: 2, tuesday: 2,
	streda: 3, stredu: 3, wednesday: 3,
	ctvrtek: 4, thursday: 4,
	patek: 5, friday: 5,
	sobota: 6, sobotu: 6, saturday: 6,
};
const WEEKDAY_PATTERN = Object.keys(WEEKDAYS).join("|");

const MONTHS: Record<string, number> = {
	ledna: 0, leden: 0, january: 0, jan: 0,
	unora: 1, unor: 1, february: 1, feb: 1,
// folded forms of března/březen, září, října/říjen, listopadu/listopad, prosince/prosinec
	brezna: 2, brezen: 2, march: 2, mar: 2,
	dubna: 3, duben: 3, april: 3, apr: 3,
	kvetna: 4, kveten: 4, may: 4,
	cervna: 5, cerven: 5, june: 5, jun: 5,
	cervence: 6, cervenec: 6, july: 6, jul: 6,
	srpna: 7, srpen: 7, august: 7, aug: 7,
	zari: 8, september: 8, sep: 8, sept: 8,
	rijna: 9, rijen: 9, october: 9, oct: 9,
	listopadu: 10, listopad: 10, november: 10, nov: 10,
	prosince: 11, prosinec: 11, december: 11, dec: 11,
};
const MONTH_PATTERN = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

const WORD_NUMBERS: Record<string, number> = {
	jeden: 1, jedna: 1, jedno: 1, one: 1,
	dva: 2, dve: 2, two: 2,
	tri: 3, three: 3,
	ctyri: 4, four: 4,
	pet: 5, five: 5,
	sest: 6, six: 6,
	sedm: 7, seven: 7,
	osm: 8, eight: 8,
	devet: 9, nine: 9,
	deset: 10, ten: 10,
	ctrnact: 14, fourteen: 14,
};
const NUMBER_PATTERN = `(?:\\d{1,3}|${Object.keys(WORD_NUMBERS).join("|")})`;
const numberValue = (value: string) => /^\d+$/.test(value) ? Number(value) : WORD_NUMBERS[value] ?? NaN;

type DateCandidate = { index: number; matched: string; kind: ParsedEventDateTime["kind"]; fields: Date };

function fieldsDate(year: number, month: number, day: number): Date | null {
	const fields = new Date(0);
	fields.setUTCFullYear(year, month, day);
	fields.setUTCHours(0, 0, 0, 0);
	// Reject overflow such as 31. 2. rolling into March.
	return fields.getUTCFullYear() === year && fields.getUTCMonth() === month && fields.getUTCDate() === day ? fields : null;
}

function addDays(fields: Date, days: number): Date {
	const next = new Date(fields);
	next.setUTCDate(next.getUTCDate() + days);
	return next;
}

/** A date given without a year means its next occurrence: this year, or next year once it has passed. */
function yearlessDate(base: Date, month: number, day: number): Date | null {
	const thisYear = fieldsDate(base.getUTCFullYear(), month, day);
	if (!thisYear) return null;
	return thisYear.getTime() >= base.getTime() ? thisYear : fieldsDate(base.getUTCFullYear() + 1, month, day);
}

function dateCandidates(text: string, base: Date): DateCandidate[] {
	const out: DateCandidate[] = [];
	const push = (match: RegExpExecArray, kind: DateCandidate["kind"], fields: Date | null) => {
		if (fields) out.push({ index: match.index, matched: match[0].trim(), kind, fields });
	};
	const scan = (pattern: RegExp, kind: DateCandidate["kind"], resolve: (match: RegExpExecArray) => Date | null) => {
		for (const match of text.matchAll(pattern)) push(match as RegExpExecArray, kind, resolve(match as RegExpExecArray));
	};

	// ISO: 2027-01-15
	scan(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, "absolute", (m) => fieldsDate(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	// Czech dotted: 15. 1. 2027 / 15.1.2027 / 15. 1. (a bare "14.30" is a time, not a date: month 30 never validates)
	scan(/\b(\d{1,2})\.\s*(\d{1,2})\.(?:\s*(\d{4}))?(?!\d)/g, "absolute", (m) => {
		const day = Number(m[1]);
		const month = Number(m[2]) - 1;
		if (month < 0 || month > 11) return null;
		return m[3] ? fieldsDate(Number(m[3]), month, day) : yearlessDate(base, month, day);
	});
	// Slash: 01/15/2027 (month first); 15/01/2027 when the first part cannot be a month.
	scan(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, "absolute", (m) => {
		const first = Number(m[1]);
		const second = Number(m[2]);
		return first > 12 ? fieldsDate(Number(m[3]), second - 1, first) : fieldsDate(Number(m[3]), first - 1, second);
	});
	// Month names: 15. ledna 2027 / 15 January 2027 / January 15, 2027 / Jan 15
	scan(new RegExp(`\\b(\\d{1,2})\\.?\\s+(${MONTH_PATTERN})\\b(?:\\s+(\\d{4}))?`, "g"), "absolute", (m) =>
		m[3] ? fieldsDate(Number(m[3]), MONTHS[m[2]], Number(m[1])) : yearlessDate(base, MONTHS[m[2]], Number(m[1])));
	scan(new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "g"), "absolute", (m) =>
		m[3] ? fieldsDate(Number(m[3]), MONTHS[m[1]], Number(m[2])) : yearlessDate(base, MONTHS[m[1]], Number(m[2])));

	// Relative days. "pozítří" / "day after tomorrow" must win over the shorter phrases inside them,
	// which the earliest-index + longest-match ordering below takes care of.
	scan(/\b(pozitri|day after tomorrow)\b/g, "relative", () => addDays(base, 2));
	scan(/\b(zitra|tomorrow)\b/g, "relative", () => addDays(base, 1));
	scan(/\b(dnes|today|tonight|dnes vecer)\b/g, "relative", () => new Date(base));
	scan(new RegExp(`\\b(?:za|in)\\s+(${NUMBER_PATTERN})\\s+(dni|dny|den|days?|tydnu|tydny|tyden|weeks?)\\b`, "g"), "relative", (m) => {
		const count = numberValue(m[1]);
		if (!Number.isFinite(count) || count < 0 || count > 366) return null;
		return addDays(base, /tyd|week/.test(m[2]) ? count * 7 : count);
	});
	scan(/\b(?:za tyden|in a week|pristi tyden|next week)\b/g, "relative", () => addDays(base, 7));

	// Weekdays: "příští pátek" / "next Friday" is the first such weekday strictly after the reference
	// day (so on a Friday it means the Friday a week later); a bare "v pátek" / "on Friday" /
	// "tento pátek" / "this Friday" may be the reference day itself.
	scan(new RegExp(`\\b(pristi|next|tento|tuto|this|v|ve|on)?\\s*(${WEEKDAY_PATTERN})\\b`, "g"), "weekday", (m) => {
		const target = WEEKDAYS[m[2]];
		let delta = (target - base.getUTCDay() + 7) % 7;
		if ((m[1] === "pristi" || m[1] === "next") && delta === 0) delta = 7;
		return addDays(base, delta);
	});

	// Earliest mention wins; at the same position the longest (most specific) phrase wins.
	return out.sort((a, b) => a.index - b.index || b.matched.length - a.matched.length);
}

type TimeCandidate = { index: number; matched: string; startMinutes: number; endMinutes: number | null };

function clockMinutes(hour: string, minute: string | undefined, meridiem: string | undefined): number | null {
	let h = Number(hour);
	const min = minute ? Number(minute) : 0;
	if (min > 59) return null;
	if (meridiem) {
		if (h < 1 || h > 12) return null;
		if (meridiem.startsWith("p") && h !== 12) h += 12;
		if (meridiem.startsWith("a") && h === 12) h = 0;
	} else if (h > 23) return null;
	return h * 60 + min;
}

const CLOCK = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?`;

function timeCandidates(text: string): TimeCandidate[] {
	const out: TimeCandidate[] = [];
	// Ranges first: 14:00-15:30, od 14:00 do 15:30, from 2pm to 3:30pm. A bare hour needs am/pm or
	// the od/from lead-in, so "15. 1. - 16. 1." is not read as a time range.
	const range = new RegExp(String.raw`\b(?:od|from)?\s*${CLOCK}\s*(?:-|–|—|do|to|az)\s*${CLOCK}\b`, "g");
	for (const match of text.matchAll(range)) {
		const [, h1, m1, mer1, h2, m2, mer2] = match;
		if (!m1 && !mer1 && !/^(od|from)\b/.test(match[0].trim())) continue;
		const start = clockMinutes(h1, m1, mer1 ?? mer2);
		const end = clockMinutes(h2, m2, mer2 ?? mer1);
		if (start === null || end === null) continue;
		out.push({ index: match.index, matched: match[0].trim(), startMinutes: start, endMinutes: end });
	}
	const single = new RegExp(String.raw`\b(?:v|ve|at|o)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|hod(?:in[uy]?)?\b)?|\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)?|\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b|\b(\d{1,2})\s*hod(?:in[uy]?)?\b|\b(poledne|noon|pulnoc|midnight)\b`, "g");
	for (const match of text.matchAll(single)) {
		if (out.some((rangeMatch) => match.index >= rangeMatch.index && match.index < rangeMatch.index + rangeMatch.matched.length)) continue;
		let minutes: number | null = null;
		if (match[10]) minutes = /poledne|noon/.test(match[10]) ? 12 * 60 : 0;
		else if (match[1] !== undefined) minutes = clockMinutes(match[1], match[2], match[3]?.startsWith("hod") ? undefined : match[3]);
		else if (match[4] !== undefined) minutes = clockMinutes(match[4], match[5], match[6]);
		else if (match[7] !== undefined) minutes = clockMinutes(match[7], undefined, match[8]);
		else if (match[9] !== undefined) minutes = clockMinutes(match[9], undefined, undefined);
		if (minutes === null) continue;
		out.push({ index: match.index, matched: match[0].trim(), startMinutes: minutes, endMinutes: null });
	}
	return out.sort((a, b) => a.index - b.index);
}

/** Stated length: "na hodinu", "for 90 minutes", "2 hodiny", "půl hodiny". Minutes, or null. */
export function parseDurationMinutes(text: string): number | null {
	const folded = foldText(text);
	if (/\b(pul hodiny|half an hour)\b/.test(folded)) return 30;
	if (/\b(na hodinu|for an hour|hodinova|hour-long)\b/.test(folded)) return 60;
	const minutes = new RegExp(`\\b(${NUMBER_PATTERN})\\s*(minut\\w*|minutes?|mins?)\\b`).exec(folded);
	if (minutes) {
		const value = numberValue(minutes[1]);
		if (Number.isFinite(value) && value > 0 && value <= 24 * 60) return value;
	}
	const hours = new RegExp(`\\b(${NUMBER_PATTERN}(?:[.,]\\d+)?)\\s*(hodin\\w*|hours?|hrs?)\\b`).exec(folded);
	if (hours) {
		const value = Number(hours[1].replace(",", "."));
		const parsed = Number.isFinite(value) ? value : numberValue(hours[1]);
		if (Number.isFinite(parsed) && parsed > 0 && parsed <= 24) return Math.round(parsed * 60);
	}
	return null;
}

/**
 * The first date (and the time nearest after it) mentioned in `text`, resolved against the
 * reference instant — for an email, its own date — in the user's timezone. Null when the text
 * names no date at all; a time without a date is not enough to place an event.
 */
export function parseEventDateTime(text: string, reference: Date | string, timeZone?: string | null): ParsedEventDateTime | null {
	const referenceDate = reference instanceof Date ? reference : new Date(reference);
	if (!text.trim() || Number.isNaN(referenceDate.getTime())) return null;
	const zone = normalizeTimeZone(timeZone);
	const base = zonedDateFields(referenceDate, zone);
	base.setUTCHours(0, 0, 0, 0);
	const folded = foldText(text);
	const [date] = dateCandidates(folded, base);
	if (!date) return null;
	const times = timeCandidates(folded);
	// The time belonging to the date is the first one at or after it; a time stated before the
	// date ("v 14:00 zítra") is the fallback.
	const time = times.find((candidate) => candidate.index >= date.index) ?? times[0] ?? null;
	const dateText = date.fields.toISOString().slice(0, 10);
	if (!time) {
		return {
			date: dateText,
			startsAt: dateFromZonedFields(date.fields, zone).toISOString(),
			endsAt: dateFromZonedFields(addDays(date.fields, 1), zone).toISOString(),
			allDay: true,
			matchedDate: date.matched,
			matchedTime: null,
			kind: date.kind,
		};
	}
	const startFields = new Date(date.fields.getTime() + time.startMinutes * 60_000);
	let endFields: Date;
	if (time.endMinutes !== null) {
		endFields = new Date(date.fields.getTime() + time.endMinutes * 60_000);
		if (endFields <= startFields) endFields = addDays(endFields, 1); // 23:00-01:00 runs past midnight
	} else {
		endFields = new Date(startFields.getTime() + (parseDurationMinutes(folded) ?? 60) * 60_000);
	}
	return {
		date: dateText,
		startsAt: dateFromZonedFields(startFields, zone).toISOString(),
		endsAt: dateFromZonedFields(endFields, zone).toISOString(),
		allDay: false,
		matchedDate: date.matched,
		matchedTime: time.matched,
		kind: date.kind,
	};
}

/** A "Místo: …" / "Location: …" line, the one location shape worth reading deterministically. */
export function parseLocationLine(text: string): string | null {
	const match = /^\s*(?:místo|misto|location|where|kde)\s*:\s*(.+)$/im.exec(text);
	const value = match?.[1]?.trim().slice(0, 300);
	return value || null;
}

const EMAIL_PATTERN = /[^\s<>()[\],;:"']+@[^\s<>()[\],;:"']+\.[^\s<>()[\],;:"']+/g;

/** Bare addresses out of From/To/Cc header values, de-duplicated, the user's own left out. */
export function addressesFromHeaders(values: Array<string | null | undefined>, ownEmail?: string | null): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		for (const match of (value ?? "").matchAll(EMAIL_PATTERN)) {
			const address = match[0].toLowerCase().replace(/[.)]+$/, "");
			if (address === ownEmail?.toLowerCase() || seen.has(address)) continue;
			seen.add(address);
			out.push(address);
		}
	}
	return out.slice(0, 50);
}

export type AiEventExtraction = {
	found: boolean;
	title: string | null;
	description: string | null;
	location: string | null;
	attendees: string[];
	/** The date/time phrase as written in the email, for the deterministic parser to resolve. */
	datePhrase: string | null;
	/** The provider's own ISO reading, only a fallback when the phrase does not parse. */
	startsAt: string | null;
	endsAt: string | null;
};

const cleanString = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** The provider's extraction JSON, tolerating code fences and prose; every field re-validated and capped. */
export function parseAiEventExtraction(raw: string): AiEventExtraction | null {
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	let value: unknown;
	try {
		value = JSON.parse(raw.slice(start, end + 1));
	} catch {
		return null;
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const attendees = Array.isArray(record.attendees)
		? addressesFromHeaders(record.attendees.filter((item): item is string => typeof item === "string"))
		: [];
	const iso = (candidate: unknown) => {
		const text = cleanString(candidate, 64);
		return text && !Number.isNaN(Date.parse(text)) ? new Date(text).toISOString() : null;
	};
	return {
		found: record.found === true,
		title: cleanString(record.title, 300),
		description: cleanString(record.description, 2_000),
		location: cleanString(record.location, 300),
		attendees,
		datePhrase: cleanString(record.datePhrase, 200),
		startsAt: iso(record.startsAt),
		endsAt: iso(record.endsAt),
	};
}

export type TriageBucket = "reply" | "archive" | "snooze" | "newsletter";
export type TriageInput = {
	subject?: string | null;
	fromAddr?: string | null;
	snippet?: string | null;
	category?: string | null;
	hasUnsubscribe?: boolean | null;
	read?: boolean | null;
	starred?: boolean | null;
};

const NEWSLETTER_SENDER = /(no-?reply|noreply|newsletter|news@|info@|marketing|notifications?@|digest|promo)/;
const REPLY_KEYWORDS = /(prosím o|prosim o|odpoved|odpověd|reply|please confirm|potvrd|urgent|asap|deadline|termin|termín|\?)/;
const SNOOZE_KEYWORDS = /(pozvanka|pozvánka|invitation|invite|pripominka|připomínka|reminder|schuzka|schůzka|meeting|rezervace|reservation|booking)/;
const ARCHIVE_KEYWORDS = /(potvrzeni objednavky|order confirmation|receipt|uctenka|účtenka|faktura|invoice|dodaci list|shipping|doruceno|delivered|fyi|pro informaci)/;

/**
 * One inbox message sorted into reply / archive / snooze / newsletter by deterministic
 * heuristics over its metadata — a proposal for the user, never an action. Reasons are
 * short English codes the assistant can explain in the user's language.
 */
export function classifyInboxMessage(input: TriageInput): { bucket: TriageBucket; reason: string; confidence: "high" | "medium" | "low" } {
	const subject = foldText(input.subject ?? "");
	const from = foldText(input.fromAddr ?? "");
	const text = `${subject} ${foldText(input.snippet ?? "")}`;
	if (input.category === "promotions" || input.category === "social" || input.category === "updates") {
		return { bucket: "newsletter", reason: `Categorised as ${input.category}`, confidence: "high" };
	}
	if (input.hasUnsubscribe || NEWSLETTER_SENDER.test(from)) {
		return { bucket: "newsletter", reason: input.hasUnsubscribe ? "Offers unsubscribe (bulk mail)" : "Automated sender address", confidence: "high" };
	}
	if (!input.read && (input.starred || REPLY_KEYWORDS.test(text))) {
		return { bucket: "reply", reason: input.starred ? "Starred and unread" : "Unread and asks for an answer or confirmation", confidence: input.starred ? "high" : "medium" };
	}
	if (SNOOZE_KEYWORDS.test(text)) {
		return { bucket: "snooze", reason: "Invitation, reminder or booking to come back to", confidence: "medium" };
	}
	if (ARCHIVE_KEYWORDS.test(text)) {
		return { bucket: "archive", reason: "Receipt, confirmation or FYI", confidence: "medium" };
	}
	if (input.read) return { bucket: "archive", reason: "Already read, nothing asks for an answer", confidence: "low" };
	return { bucket: "reply", reason: "Unread personal mail", confidence: "low" };
}

/** Whether an unread message belongs in the day brief's important list. */
export function isImportantMessage(input: TriageInput): boolean {
	if (input.starred) return true;
	if (input.category === "promotions" || input.category === "social" || input.category === "updates") return false;
	if (input.hasUnsubscribe || NEWSLETTER_SENDER.test(foldText(input.fromAddr ?? ""))) return false;
	return true;
}
