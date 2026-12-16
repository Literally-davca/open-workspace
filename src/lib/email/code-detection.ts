/**
 * Finds copy-worthy codes in a message's subject and body: verification/OTP
 * codes, discount codes and parcel tracking numbers.
 *
 * Pure and client-side by design: it runs on text the reader already has, so a
 * code is never logged or sent anywhere extra — the only place it goes is the
 * clipboard when the user taps Copy.
 *
 * Every match is anchored to a keyword ("verification code", "slevový kód",
 * "číslo zásilky", ...) with the token immediately next to it. Bare numbers are
 * never guessed at, which is what keeps years, amounts, dates and phone
 * numbers out: "Order total 1 299 Kč, delivery in 2026" has no code keyword,
 * and "call us on 777 123 456" is not next to one either.
 */

export type DetectedCodeKind = "verification" | "discount" | "tracking";

export type DetectedCode = {
	kind: DetectedCodeKind;
	/** The code as it should be pasted: digit groups joined, no separators. */
	code: string;
};

const MAX_CODES = 4;
const MAX_TEXT_LENGTH = 20_000;

/** Diacritic-folded copy for keyword matching; positions are preserved (á -> a). */
function fold(text: string): string {
	return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** URLs and addresses carry long digit/alphanumeric runs that are not codes. */
function stripLinks(text: string): string {
	return text.replace(/https?:\/\/\S+/gi, " ").replace(/\b\S+@\S+\.\S+\b/g, " ");
}

const VERIFICATION_KEYWORD =
	"(?:verification code|security code|one[- ]time (?:code|password|passcode|pin)|confirmation code|login code|sign[- ]in code|access code|otp|passcode|overovaci kod|bezpecnostni kod|jednorazovy kod|jednorazove heslo|potvrzovaci kod|prihlasovaci kod|kod pro prihlaseni|kod pro overeni|vas kod|your code)";

const DISCOUNT_KEYWORD =
	"(?:discount code|promo(?:tion)? code|coupon code|voucher code|slevovy kod|kod na slevu|kupon|coupon|voucher)";

const TRACKING_KEYWORD =
	"(?:tracking (?:number|code|id)|parcel (?:number|id)|shipment (?:number|id)|cislo zasilky|sledovaci cislo|podaci cislo|cislo baliku)";

/** "code is", "kód:", "code -" between the keyword and the token. */
const CONNECTOR = "\\s*(?:is|je|zní|zni|:|=|-|–)?\\s*[:=]?\\s*";

/**
 * A token is not a code when it is part of something longer: a digit or a
 * digit-separator on either side means a phone number, a date or an amount
 * ("777 123 456", "12. 5. 2026", "1 299"), and a currency or % right after
 * means a price or a percentage.
 */
function isStandalone(text: string, start: number, end: number): boolean {
	const before = text.slice(Math.max(0, start - 3), start);
	const after = text.slice(end, end + 8);
	if (/[\d]$/.test(before)) return false;
	if (/[\d][\s.\-/]$/.test(before)) return false;
	if (/^[\d]/.test(after)) return false;
	if (/^[\s.\-/][\d]/.test(after)) return false;
	if (/^\s*(?:%|kc|czk|eur|usd|€|\$)/i.test(after)) return false;
	if (/(?:€|\$|kc|czk)\s*$/i.test(before)) return false;
	return true;
}

type Candidate = DetectedCode & { index: number };

function collect(
	text: string,
	kind: DetectedCodeKind,
	pattern: RegExp,
	accept: (raw: string) => string | null,
	out: Candidate[],
): void {
	for (const match of text.matchAll(pattern)) {
		const raw = match[1];
		const start = (match.index ?? 0) + match[0].indexOf(raw);
		if (!isStandalone(text, start, start + raw.length)) continue;
		const code = accept(raw);
		if (code) out.push({ kind, code, index: match.index ?? 0 });
	}
}

/** 4-8 digits, optionally grouped 3-3 / 4-4 / 2-2-2, or a 4-8 char letter+digit mix. */
function acceptVerification(raw: string): string | null {
	const compact = raw.replace(/[\s-]/g, "");
	if (/^\d{4,8}$/.test(compact)) return compact;
	if (/^(?=.*\d)(?=.*[a-zA-Z])[a-zA-Z0-9]{4,8}$/.test(compact)) return compact.toUpperCase();
	return null;
}

/** Letters required, and a digit, hyphen or all-caps shape, so plain words stay out. */
function acceptDiscount(raw: string): string | null {
	const code = raw.replace(/^["'„“]|["'“”.,;:!?)]$/g, "");
	if (code.length < 4 || code.length > 24) return null;
	if (!/[a-zA-Z]/.test(code)) return null;
	if (!/[\d-]/.test(code) && code !== code.toUpperCase()) return null;
	return code.toUpperCase();
}

/** Long alphanumeric or digit runs; short numbers are order ids, not tracking. */
function acceptTracking(raw: string): string | null {
	const code = raw.replace(/[\s-]/g, "").toUpperCase();
	if (/^\d{8,22}$/.test(code)) return code;
	if (/^(?=.*\d)[A-Z0-9]{8,30}$/.test(code)) return code;
	return null;
}

function scan(text: string, out: Candidate[]): void {
	const folded = fold(stripLinks(text)).slice(0, MAX_TEXT_LENGTH);

	// "Your verification code is 123 456" / "ověřovací kód: A1B2C3"
	collect(
		folded,
		"verification",
		new RegExp(`${VERIFICATION_KEYWORD}${CONNECTOR}["'„“]?(\\d{2,4}[\\s-]\\d{2,4}(?:[\\s-]\\d{2,4})?|[a-zA-Z0-9]{4,8})\\b`, "gi"),
		acceptVerification,
		out,
	);
	// "123456 is your verification code"
	collect(
		folded,
		"verification",
		new RegExp(`\\b(\\d{4,8}|(?=[a-zA-Z0-9]*\\d)[a-zA-Z0-9]{4,8})\\s+(?:is|je)\\s+(?:your|vas|tvuj)?\\s*${VERIFICATION_KEYWORD}`, "gi"),
		acceptVerification,
		out,
	);
	// "Use code SAVE20" / "použijte kód LETO-2026" and "discount code: SAVE20"
	collect(
		folded,
		"discount",
		new RegExp(`(?:${DISCOUNT_KEYWORD}|use code|pouzijte kod|zadejte kod|enter code)${CONNECTOR}["'„“]?([a-zA-Z0-9][a-zA-Z0-9-]{3,23})`, "gi"),
		acceptDiscount,
		out,
	);
	// "Tracking number: 1Z999AA10123456784" / "číslo zásilky 12345678901"
	collect(
		folded,
		"tracking",
		new RegExp(`${TRACKING_KEYWORD}${CONNECTOR}["'„“]?(\\d{2,4}(?:[\\s-]\\d{2,4}){1,4}|[a-zA-Z0-9][a-zA-Z0-9-]{7,29})`, "gi"),
		acceptTracking,
		out,
	);
	// S10 postal format stands alone even without a keyword: RR123456789CZ
	collect(folded, "tracking", /\b([A-Z]{2}\d{9}[A-Z]{2})\b/g, acceptTracking, out);
}

/**
 * Codes in a message, subject first, then body; verification codes before
 * discount and tracking ones. Deduplicated, at most four.
 */
export function detectMessageCodes(input: {
	subject?: string | null;
	body?: string | null;
}): DetectedCode[] {
	const found: Candidate[] = [];
	if (input.subject) scan(input.subject, found);
	const subjectCount = found.length;
	if (input.body) scan(input.body, found);

	const kindOrder: Record<DetectedCodeKind, number> = { verification: 0, discount: 1, tracking: 2 };
	const seen = new Set<string>();
	return found
		.map((candidate, order) => ({ candidate, order, inSubject: order < subjectCount }))
		.sort((a, b) =>
			kindOrder[a.candidate.kind] - kindOrder[b.candidate.kind]
			|| Number(b.inSubject) - Number(a.inSubject)
			|| a.order - b.order)
		.filter(({ candidate }) => {
			const key = `${candidate.kind}:${candidate.code}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		})
		.slice(0, MAX_CODES)
		.map(({ candidate }) => ({ kind: candidate.kind, code: candidate.code }));
}
