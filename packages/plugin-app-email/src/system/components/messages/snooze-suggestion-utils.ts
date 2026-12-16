import { dateFromZonedFields, zonedDateFields } from "@mailflare/plugin-sdk/host/lib/time/utils";

export type SnoozeSuggestion = {
	/** When to bring the message back. */
	until: Date;
	/** The words in the message the suggestion came from, for the dialog label. */
	matched: string;
};

const MAX_AHEAD_DAYS = 60;
const REMIND_HOUR = 8;

const WEEKDAYS: Record<string, number> = {
	// Czech, nominative and the forms after "v"/"do" (diacritics stripped).
	pondeli: 1, utery: 2, streda: 3, stredu: 3, stredy: 3, ctvrtek: 4, ctvrka: 4, patek: 5, patku: 5, sobota: 6, sobotu: 6, soboty: 6, nedele: 0, nedeli: 0,
	monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 0,
};

const MONTHS: Record<string, number> = {
	ledna: 1, unora: 2, brezna: 3, dubna: 4, kvetna: 5, cervna: 6, cervence: 7, srpna: 8, zari: 9, rijna: 10, listopadu: 11, prosince: 12,
	january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
	jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function normalize(text: string): string {
	return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** The sender's own words only: quoted history carries other people's old dates. */
function ownText(subject: string | null | undefined, body: string | null | undefined): string {
	const lines = (body ?? "").split(/\r?\n/).filter((line) => !line.trimStart().startsWith(">"));
	return `${subject ?? ""}\n${lines.join("\n")}`.slice(0, 4_000);
}

type Candidate = { fields: Date; matched: string };

/**
 * A snooze time suggested by a date the message itself mentions — "do pátku",
 * "zítra v 10", "next Friday", "15. 1." — so the dialog can offer it next to
 * the fixed presets. Heuristic and Czech/English only; it only ever pre-fills
 * a choice the user confirms. Returns null when nothing usable is mentioned.
 *
 * A mentioned day suggests 08:00 that day in the user's time zone; a mentioned
 * time suggests an hour before it. Past mentions and anything over
 * {@link MAX_AHEAD_DAYS} days out are ignored, and the earliest remaining
 * mention wins.
 */
export function suggestSnoozeFromContent(
	subject: string | null | undefined,
	body: string | null | undefined,
	now = new Date(),
	timeZone: string,
): SnoozeSuggestion | null {
	const text = normalize(ownText(subject, body));
	const today = zonedDateFields(now, timeZone);
	today.setUTCHours(0, 0, 0, 0);
	const candidates: Candidate[] = [];

	const addDay = (offsetDays: number, matched: string, hour = REMIND_HOUR, minute = 0) => {
		const fields = new Date(today);
		fields.setUTCDate(fields.getUTCDate() + offsetDays);
		fields.setUTCHours(hour, minute, 0, 0);
		candidates.push({ fields, matched });
	};
	const addDate = (year: number, month: number, day: number, matched: string, hour = REMIND_HOUR, minute = 0) => {
		const fields = new Date(Date.UTC(year, month - 1, day, hour, minute));
		// Reject overflow dates such as 31. 2.
		if (fields.getUTCMonth() !== month - 1 || fields.getUTCDate() !== day) return;
		candidates.push({ fields, matched });
	};
	// "v 10:00" / "at 3pm" near a mention: an hour before, so there is time to act.
	const timeNear = (index: number): { hour: number; minute: number } | null => {
		const window = text.slice(Math.max(0, index - 24), index + 48);
		const match = /\b(?:v|ve|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/.exec(window)
			?? /\b(\d{1,2}):(\d{2})\b/.exec(window);
		if (!match) return null;
		let hour = Number(match[1]);
		const minute = Number(match[2] ?? 0);
		if (match[3] === "pm" && hour < 12) hour += 12;
		if (match[3] === "am" && hour === 12) hour = 0;
		if (hour > 23 || minute > 59) return null;
		const before = new Date(Date.UTC(2000, 0, 1, hour, minute) - 60 * 60 * 1000);
		return { hour: before.getUTCHours(), minute: before.getUTCMinutes() };
	};

	for (const match of text.matchAll(/\b(dnes|today)\b/g)) {
		const time = timeNear(match.index);
		if (time) addDay(0, match[0], time.hour, time.minute);
	}
	for (const match of text.matchAll(/\b(zitra|tomorrow)\b/g)) {
		const time = timeNear(match.index);
		addDay(1, match[0], time?.hour, time?.minute);
	}
	for (const match of text.matchAll(/\b(pozitri|day after tomorrow)\b/g)) addDay(2, match[0]);
	for (const match of text.matchAll(/\b(?:za|in)\s+(\d{1,2})\s+(?:dni|dnu|dny|days?)\b/g)) {
		addDay(Number(match[1]), match[0]);
	}
	for (const match of text.matchAll(/\b(pristi tyden|next week)\b/g)) addDay(7, match[0]);
	for (const match of text.matchAll(/\b(pristi mesic|next month)\b/g)) addDay(30, match[0]);

	const weekdayPattern = new RegExp(`\\b(pristi|next)?\\s*(?:v|ve|do|on|by)?\\s*(${Object.keys(WEEKDAYS).join("|")})\\b`, "g");
	for (const match of text.matchAll(weekdayPattern)) {
		const target = WEEKDAYS[match[2]];
		let offset = (target - today.getUTCDay() + 7) % 7;
		// "v pátek" said on Friday: today is too late to snooze to, so next week.
		if (offset === 0) offset = 7;
		// "příští pátek" / "next Friday" is the Friday of next week, not this one.
		else if (match[1]) offset += 7;
		const time = timeNear(match.index);
		addDay(offset, match[0].trim(), time?.hour, time?.minute);
	}

	// Explicit dates: 15. 1. / 15.1.2027 / 2027-01-15 / 15. ledna / January 15.
	for (const match of text.matchAll(/\b(\d{1,2})\.\s?(\d{1,2})\.(?:\s?(\d{4}))?(?!\d)/g)) {
		const day = Number(match[1]);
		const month = Number(match[2]);
		if (month < 1 || month > 12) continue;
		const time = timeNear(match.index);
		if (match[3]) addDate(Number(match[3]), month, day, match[0], time?.hour, time?.minute);
		else {
			addDate(today.getUTCFullYear(), month, day, match[0], time?.hour, time?.minute);
			addDate(today.getUTCFullYear() + 1, month, day, match[0], time?.hour, time?.minute);
		}
	}
	for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
		const time = timeNear(match.index);
		addDate(Number(match[1]), Number(match[2]), Number(match[3]), match[0], time?.hour, time?.minute);
	}
	const monthPattern = Object.keys(MONTHS).join("|");
	for (const match of text.matchAll(new RegExp(`\\b(\\d{1,2})\\.?\\s+(${monthPattern})\\b(?:\\s+(\\d{4}))?`, "g"))) {
		const time = timeNear(match.index);
		const year = match[3] ? Number(match[3]) : today.getUTCFullYear();
		addDate(year, MONTHS[match[2]], Number(match[1]), match[0], time?.hour, time?.minute);
		if (!match[3]) addDate(year + 1, MONTHS[match[2]], Number(match[1]), match[0], time?.hour, time?.minute);
	}
	for (const match of text.matchAll(new RegExp(`\\b(${monthPattern})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "g"))) {
		const time = timeNear(match.index);
		const year = match[3] ? Number(match[3]) : today.getUTCFullYear();
		addDate(year, MONTHS[match[1]], Number(match[2]), match[0], time?.hour, time?.minute);
		if (!match[3]) addDate(year + 1, MONTHS[match[1]], Number(match[2]), match[0], time?.hour, time?.minute);
	}

	const limit = now.getTime() + MAX_AHEAD_DAYS * 24 * 60 * 60 * 1000;
	const usable = candidates
		.map((candidate) => ({ until: dateFromZonedFields(candidate.fields, timeZone), matched: candidate.matched }))
		.filter((candidate) => candidate.until.getTime() > now.getTime() + 15 * 60 * 1000 && candidate.until.getTime() <= limit)
		.sort((a, b) => a.until.getTime() - b.until.getTime());
	return usable[0] ?? null;
}
