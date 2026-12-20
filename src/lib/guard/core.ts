/*
 * OpenGuard (DLP) pure core: detectors, rule validation and text evaluation.
 * No imports, so the node:test suite can bundle it directly (same pattern as
 * src/lib/sign/core.ts). Persistence, HTTP and OCR live in store/service/ocr.
 *
 * Privacy rule: a finding never carries the raw sensitive value. It carries
 * a masked excerpt (context with every overlapping match masked) and the
 * SHA-256 of the normalised value, so incidents can be correlated ("same
 * card again") without storing the card.
 */

export const GUARD_SCOPES = ["mail", "drive", "chat", "forms", "all"] as const;
export type GuardScope = (typeof GUARD_SCOPES)[number];
export const GUARD_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type GuardScanScope = Exclude<GuardScope, "all">;

export const GUARD_ACTIONS = ["monitor", "warn", "block", "quarantine"] as const;
export type GuardAction = (typeof GUARD_ACTIONS)[number];

export const GUARD_DETECTOR_KINDS = [
	"payment_card",
	"iban",
	"cz_birth_number",
	"email",
	"api_key",
	"password",
	"keyword",
	"regex",
] as const;
export type GuardDetectorKind = (typeof GUARD_DETECTOR_KINDS)[number];

export type GuardDetector = {
	kind: GuardDetectorKind;
	/** keyword detector only. */
	keyword?: string;
	/** regex detector only (pattern body; flags restricted, see validateCustomRegex). */
	pattern?: string;
	flags?: string;
};

export type GuardRule = {
	id: string;
	name: string;
	enabled: boolean;
	scope: GuardScope;
	/** Default is monitor (David, 2026-12-20): observe first, block only per admin rule. */
	action: GuardAction;
	detectors: GuardDetector[];
	/** Findings needed before the rule fires. */
	minCount: number;
};

export type GuardFinding = {
	detector: GuardDetectorKind;
	/** Masked value, e.g. "**** **** **** 4242". Never the raw value. */
	masked: string;
	/** Masked context excerpt around the match. */
	excerpt: string;
	/** SHA-256 hex of the normalised raw value. */
	hash: string;
	/** Offset in the scanned text (not content). */
	index: number;
};

export type GuardRuleMatch = {
	ruleId: string;
	ruleName: string;
	action: GuardAction;
	count: number;
	findings: GuardFinding[];
};

export type GuardDecision = "allow" | "warn" | "block" | "quarantine";

export type GuardEvaluation = {
	decision: GuardDecision;
	matches: GuardRuleMatch[];
	/** True when the input exceeded the scan cap and only a prefix was scanned. */
	truncated: boolean;
	scannedChars: number;
};

/** Hard caps so a huge paste/attachment cannot stall a send path. */
export const GUARD_MAX_SCAN_CHARS = 200_000;
export const GUARD_MAX_FINDINGS_PER_RULE = 50;
export const GUARD_MAX_MATCHES_PER_DETECTOR = 200;
export const GUARD_MAX_REGEX_PATTERN_CHARS = 200;
export const GUARD_MAX_KEYWORD_CHARS = 100;

/* ------------------------------------------------------------------ sha256 */

// Compact synchronous SHA-256 (findings are built in pure code; the async
// WebCrypto digest would force every detector call async). Standard FIPS
// 180-4 constants/rounds; verified against known vectors in the tests.
const SHA256_K = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

export function sha256Hex(input: string): string {
	const bytes = new TextEncoder().encode(input);
	const bitLength = bytes.length * 8;
	const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
	const padded = new Uint8Array(paddedLength);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(paddedLength - 4, bitLength >>> 0);
	view.setUint32(paddedLength - 8, Math.floor(bitLength / 2 ** 32));
	let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
	const w = new Uint32Array(64);
	const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
		for (let i = 16; i < 64; i++) {
			const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
			const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
			w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
		}
		let [a, b, c, d, e, f, g, hh] = h;
		for (let i = 0; i < 64; i++) {
			const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
			const ch = (e & f) ^ (~e & g);
			const temp1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
			const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (s0 + maj) >>> 0;
			hh = g; g = f; f = e; e = (d + temp1) >>> 0;
			d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
		}
		h = h.map((value, i) => (value + [a, b, c, d, e, f, g, hh][i]) >>> 0);
	}
	return h.map((value) => value.toString(16).padStart(8, "0")).join("");
}

/* ---------------------------------------------------------------- detectors */

type RawMatch = { kind: GuardDetectorKind; raw: string; index: number; normalised: string };

export function luhnValid(digits: string): boolean {
	if (!/^\d{13,19}$/.test(digits)) return false;
	if (/^(\d)\1+$/.test(digits)) return false;
	let sum = 0;
	let double = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let digit = digits.charCodeAt(i) - 48;
		if (double) {
			digit *= 2;
			if (digit > 9) digit -= 9;
		}
		sum += digit;
		double = !double;
	}
	return sum % 10 === 0;
}

function findPaymentCards(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	// 13-19 digits, optionally grouped by single spaces/dashes. The lookarounds
	// keep us from carving a "card" out of a longer digit run (order numbers).
	for (const match of text.matchAll(/(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g)) {
		const digits = match[0].replace(/[ -]/g, "");
		if (luhnValid(digits)) {
			matches.push({ kind: "payment_card", raw: match[0], index: match.index, normalised: digits });
		}
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

const IBAN_LENGTHS: Record<string, number> = {
	AL: 28, AT: 20, BE: 16, BG: 22, CH: 21, CZ: 24, DE: 22, DK: 18, ES: 24, FI: 18,
	FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IT: 27, LU: 20, NL: 18, NO: 15,
	PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
};

export function ibanValid(value: string): boolean {
	const compact = value.replace(/[\s-]/g, "").toUpperCase();
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
	const expected = IBAN_LENGTHS[compact.slice(0, 2)];
	if (expected !== undefined && compact.length !== expected) return false;
	const rearranged = compact.slice(4) + compact.slice(0, 4);
	let remainder = 0;
	for (const char of rearranged) {
		const digits = char >= "A" && char <= "Z" ? String(char.charCodeAt(0) - 55) : char;
		for (const digit of digits) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
	}
	return remainder === 1;
}

function findIbans(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	for (const match of text.matchAll(/(?<![A-Z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?(?![A-Z0-9])/g)) {
		const compact = match[0].replace(/ /g, "");
		if (ibanValid(compact)) {
			matches.push({ kind: "iban", raw: match[0], index: match.index, normalised: compact });
		}
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

/**
 * Czech/Slovak rodné číslo: YYMMDD/XXX (pre-1954, 9 digits, no check digit)
 * or YYMMDD/XXXX (10 digits, whole number divisible by 11; the historical
 * exception where the remainder is 10 and the check digit is 0 is accepted).
 * Month encodes sex (+50) and, since 2004, overflow series (+20/+70).
 */
export function czBirthNumberValid(value: string): boolean {
	const compact = value.replace(/[\s/]/g, "");
	if (!/^\d{9,10}$/.test(compact)) return false;
	const yy = Number(compact.slice(0, 2));
	let month = Number(compact.slice(2, 4));
	const day = Number(compact.slice(4, 6));
	if (month > 70) month -= 70;
	else if (month > 50) month -= 50;
	else if (month > 20) month -= 20;
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	// Reject impossible dates (30 Feb etc.) for both centuries the number can mean.
	const plausible = [1900 + yy, 2000 + yy].some((year) => {
		const date = new Date(Date.UTC(year, month - 1, day));
		return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
	});
	if (!plausible) return false;
	if (compact.length === 9) return yy <= 53; // 9-digit form was only issued before 1954
	const whole = Number(compact);
	if (whole % 11 === 0) return true;
	// Exception: first nine digits mod 11 == 10 and check digit 0.
	return Number(compact.slice(0, 9)) % 11 === 10 && compact.endsWith("0");
}

function findBirthNumbers(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	// Require the slash (or a standalone 10-digit run) so plain dates/order
	// numbers do not fire; the checksum does the rest.
	for (const match of text.matchAll(/(?<!\d)\d{6}\/\d{3,4}(?!\d)|(?<!\d)\d{10}(?!\d)/g)) {
		if (czBirthNumberValid(match[0])) {
			matches.push({
				kind: "cz_birth_number",
				raw: match[0],
				index: match.index,
				normalised: match[0].replace("/", ""),
			});
		}
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

function findEmails(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	for (const match of text.matchAll(/(?<![\w.+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![\w-])/g)) {
		matches.push({ kind: "email", raw: match[0], index: match.index, normalised: match[0].toLowerCase() });
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

const API_KEY_PATTERNS: RegExp[] = [
	/-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/g,
	/\bsk-(?:live|test|proj|ant)?-?[A-Za-z0-9_-]{20,}\b/g,
	/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
	/\bAIza[0-9A-Za-z_-]{35}\b/g,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
	/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
	// Labelled assignments: api_key = "...", "secret": '...', token: ...
	/\b(?:api[_-]?key|secret|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}["']?/gi,
];

function findApiKeys(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	const seen = new Set<string>();
	for (const pattern of API_KEY_PATTERNS) {
		for (const match of text.matchAll(pattern)) {
			const key = `${match.index}:${match[0]}`;
			if (seen.has(key)) continue;
			seen.add(key);
			matches.push({ kind: "api_key", raw: match[0], index: match.index, normalised: match[0] });
			if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) return matches;
		}
	}
	return matches.sort((a, b) => a.index - b.index);
}

const PASSWORD_PLACEHOLDERS = /^(?:\*+|x+|\.{3,}|<[^>]*>|\{\{[^}]*\}\}|heslo|password|passwd|changeme|your[-_ ]?password)$/i;

function findPasswords(text: string): RawMatch[] {
	const matches: RawMatch[] = [];
	// "heslo: ...", "password = ...", "moje heslo je ..." (EN + CS labels).
	const pattern = /\b(?:heslo|password|passwd|pwd)\b\s*(?:je|is|:|=)?\s*["']?([^\s"'<>,;]{4,64})["']?/gi;
	for (const match of text.matchAll(pattern)) {
		const value = match[1];
		if (!value || PASSWORD_PLACEHOLDERS.test(value)) continue;
		// The finding spans label + value; masking hides the value, the label
		// is what makes the excerpt recognisable to an admin.
		matches.push({ kind: "password", raw: match[0], index: match.index, normalised: value });
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

function findKeyword(text: string, keyword: string): RawMatch[] {
	const matches: RawMatch[] = [];
	const haystack = text.toLowerCase();
	const needle = keyword.toLowerCase();
	let from = 0;
	while (matches.length < GUARD_MAX_MATCHES_PER_DETECTOR) {
		const index = haystack.indexOf(needle, from);
		if (index < 0) break;
		matches.push({ kind: "keyword", raw: text.slice(index, index + needle.length), index, normalised: needle });
		from = index + Math.max(1, needle.length);
	}
	return matches;
}

/**
 * ReDoS guard for admin-supplied patterns. This is a heuristic gate, not a
 * proof: pattern length is capped, backreferences and lookbehind are banned,
 * quantified groups that themselves contain a quantifier or an alternation
 * (the classic (a+)+ / (a|aa)* shapes) are banned, repeat bounds are capped,
 * and at scan time the input and match count are capped (see evaluateGuard).
 */
export function validateCustomRegex(pattern: string, flags = ""): { ok: true; flags: string } | { ok: false; error: string } {
	if (!pattern || pattern.length > GUARD_MAX_REGEX_PATTERN_CHARS) {
		return { ok: false, error: `Pattern must be 1-${GUARD_MAX_REGEX_PATTERN_CHARS} characters` };
	}
	if (!/^[ims]*$/.test(flags)) return { ok: false, error: "Only i, m and s flags are allowed" };
	if (/\\[1-9]|\\k</.test(pattern)) return { ok: false, error: "Backreferences are not allowed" };
	if (/\(\?<[=!]/.test(pattern)) return { ok: false, error: "Lookbehind is not allowed" };
	if (/\([^)]*[+*][^)]*\)\s*(?:[+*]|\{)/.test(pattern)) {
		return { ok: false, error: "Nested quantifiers like (a+)+ are not allowed (ReDoS risk)" };
	}
	if (/\([^)]*\|[^)]*\)\s*(?:[+*]|\{)/.test(pattern)) {
		return { ok: false, error: "Quantified alternation groups like (a|aa)* are not allowed (ReDoS risk)" };
	}
	if (/(?:\.\*){2,}|(?:\.\+){2,}/.test(pattern)) {
		return { ok: false, error: "Repeated .* or .+ is not allowed (ReDoS risk)" };
	}
	for (const bound of pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
		if (Number(bound[1]) > 1000 || (bound[2] && Number(bound[2]) > 1000)) {
			return { ok: false, error: "Repeat bounds above 1000 are not allowed" };
		}
	}
	try {
		new RegExp(pattern, flags);
	} catch {
		return { ok: false, error: "Pattern is not a valid regular expression" };
	}
	return { ok: true, flags };
}

function findCustomRegex(text: string, detector: GuardDetector): RawMatch[] {
	const checked = validateCustomRegex(detector.pattern ?? "", detector.flags ?? "");
	if (!checked.ok) return []; // invalid stored pattern never fires (validation rejects it at save)
	const matches: RawMatch[] = [];
	const regex = new RegExp(detector.pattern!, `${checked.flags}g`);
	for (const match of text.matchAll(regex)) {
		if (!match[0]) continue; // zero-length matches carry no content to protect
		matches.push({ kind: "regex", raw: match[0].slice(0, 500), index: match.index, normalised: match[0] });
		if (matches.length >= GUARD_MAX_MATCHES_PER_DETECTOR) break;
	}
	return matches;
}

function runDetector(text: string, detector: GuardDetector): RawMatch[] {
	switch (detector.kind) {
		case "payment_card": return findPaymentCards(text);
		case "iban": return findIbans(text);
		case "cz_birth_number": return findBirthNumbers(text);
		case "email": return findEmails(text);
		case "api_key": return findApiKeys(text);
		case "password": return findPasswords(text);
		case "keyword": return detector.keyword ? findKeyword(text, detector.keyword) : [];
		case "regex": return findCustomRegex(text, detector);
	}
}

/* ----------------------------------------------------------------- redaction */

export function maskValue(kind: GuardDetectorKind, raw: string): string {
	switch (kind) {
		case "payment_card": {
			const digits = raw.replace(/[ -]/g, "");
			return `**** **** **** ${digits.slice(-4)}`;
		}
		case "iban": {
			const compact = raw.replace(/[\s-]/g, "").toUpperCase();
			return `${compact.slice(0, 4)} **** **** ${compact.slice(-4)}`;
		}
		case "cz_birth_number":
			return "******/**" + raw.replace("/", "").slice(-2);
		case "email": {
			const [local, domain] = raw.split("@");
			return `${local.slice(0, 1)}***@${domain ?? ""}`;
		}
		case "password":
			return raw.replace(/([:=]|\bje\b|\bis\b)\s*["']?\S+["']?/i, "$1 ********");
		case "api_key":
			return raw.length <= 8 ? "********" : `${raw.slice(0, 3)}********${raw.slice(-2)}`;
		default:
			return raw.length <= 2 ? "**" : `${raw.slice(0, 1)}***${raw.slice(-1)}`;
	}
}

/**
 * Context excerpt with this match — and every other match overlapping the
 * window — masked, so the excerpt cannot leak a neighbouring secret.
 */
function maskedExcerpt(text: string, match: RawMatch, all: RawMatch[]): string {
	const start = Math.max(0, match.index - 40);
	const end = Math.min(text.length, match.index + match.raw.length + 40);
	let excerpt = "";
	let cursor = start;
	const overlapping = all
		.filter((other) => other.index < end && other.index + other.raw.length > start)
		.sort((a, b) => a.index - b.index);
	for (const other of overlapping) {
		const from = Math.max(cursor, other.index);
		if (from > cursor) excerpt += text.slice(cursor, from);
		if (other.index + other.raw.length > cursor) {
			excerpt += maskValue(other.kind, other.raw);
			cursor = Math.min(end, other.index + other.raw.length);
		}
	}
	if (cursor < end) excerpt += text.slice(cursor, end);
	return excerpt.replace(/\s+/g, " ").trim().slice(0, 200);
}

function toFinding(text: string, match: RawMatch, all: RawMatch[]): GuardFinding {
	return {
		detector: match.kind,
		masked: maskValue(match.kind, match.raw),
		excerpt: maskedExcerpt(text, match, all),
		hash: sha256Hex(match.normalised),
		index: match.index,
	};
}

/* ---------------------------------------------------------------- evaluation */

const ACTION_RANK: Record<GuardAction, number> = { monitor: 0, warn: 1, quarantine: 2, block: 3 };

export function ruleAppliesToScope(rule: GuardRule, scope: GuardScanScope): boolean {
	return rule.enabled && (rule.scope === "all" || rule.scope === scope);
}

/**
 * Evaluates text against the rules for one scope. Monitor rules match (and
 * the service records an incident) but never change the decision; warn,
 * quarantine and block escalate it. Overlapping matches from several
 * detectors of one rule are de-duplicated by span.
 */
export function evaluateGuard(text: string, rules: GuardRule[], scope: GuardScanScope): GuardEvaluation {
	const scanned = text.slice(0, GUARD_MAX_SCAN_CHARS);
	const matches: GuardRuleMatch[] = [];
	let decision: GuardDecision = "allow";
	for (const rule of rules) {
		if (!ruleAppliesToScope(rule, scope)) continue;
		const raw: RawMatch[] = [];
		const seenSpans = new Set<string>();
		for (const detector of rule.detectors) {
			for (const match of runDetector(scanned, detector)) {
				const span = `${match.index}:${match.index + match.raw.length}`;
				if (seenSpans.has(span)) continue;
				seenSpans.add(span);
				raw.push(match);
			}
		}
		raw.sort((a, b) => a.index - b.index);
		if (raw.length < Math.max(1, rule.minCount)) continue;
		matches.push({
			ruleId: rule.id,
			ruleName: rule.name,
			action: rule.action,
			count: raw.length,
			findings: raw.slice(0, GUARD_MAX_FINDINGS_PER_RULE).map((match) => toFinding(scanned, match, raw)),
		});
		if (rule.action !== "monitor" && ACTION_RANK[rule.action] > (decision === "allow" ? 0 : ACTION_RANK[decision])) {
			decision = rule.action;
		}
	}
	return { decision, matches, truncated: text.length > GUARD_MAX_SCAN_CHARS, scannedChars: scanned.length };
}

export type GuardScanSummaryKind =
	| "clean"
	| "monitor"
	| "warn"
	| "block"
	| "quarantine"
	| "unscanned-allow"
	| "unscanned-warn"
	| "unscanned-block";

export type GuardScanSummary = {
	kind: GuardScanSummaryKind;
	/** Rules that matched (0 for a clean or unscanned result). */
	matchedRules: number;
	/** Sum of match.count — the real finding total. */
	totalFindings: number;
	/** Findings actually present in the payload (capped per rule). */
	shownFindings: number;
	/** True when extraction was skipped, so "no findings" means "not checked". */
	unscanned: boolean;
};

/**
 * One consistent headline for a scan result. The raw decision alone is
 * misleading in the UI: a monitor rule leaves decision="allow" while still
 * matching (so "allowed — no rule fired" contradicted the findings listed
 * under it), and an unscannable file can be allowed/blocked with zero
 * findings because nothing was checked at all. The summary kind keeps the
 * headline, the rule count and the finding count telling the same story.
 */
export function summarizeGuardScan(result: {
	decision: GuardDecision;
	matches: readonly { count: number; findings: readonly unknown[] }[];
	extractionStatus?: string;
}): GuardScanSummary {
	const matchedRules = result.matches.length;
	const totalFindings = result.matches.reduce((sum, match) => sum + Math.max(0, match.count), 0);
	const shownFindings = result.matches.reduce((sum, match) => sum + match.findings.length, 0);
	const unscanned = (result.extractionStatus ?? "").startsWith("skipped-");
	let kind: GuardScanSummaryKind;
	if (unscanned && matchedRules === 0) {
		kind =
			result.decision === "block" || result.decision === "quarantine"
				? "unscanned-block"
				: result.decision === "warn"
					? "unscanned-warn"
					: "unscanned-allow";
	} else if (result.decision === "allow") {
		kind = matchedRules > 0 ? "monitor" : "clean";
	} else {
		kind = result.decision;
	}
	return { kind, matchedRules, totalFindings, shownFindings, unscanned };
}

/**
 * What to do when content could not be scanned at all (e.g. an image with no
 * OCR profile): fail closed only where an admin explicitly chose block or
 * quarantine; warn surfaces a warning; monitor just records the skip. A
 * silent pass under a block rule would make the rule decorative.
 */
export function decideUnscanned(actions: GuardAction[]): "block" | "warn" | "record-skip" | "allow" {
	if (actions.some((action) => action === "block" || action === "quarantine")) return "block";
	if (actions.some((action) => action === "warn")) return "warn";
	if (actions.length) return "record-skip";
	return "allow";
}

/* --------------------------------------------------------------- validation */

export type GuardRuleInput = Omit<GuardRule, "id">;

export function validateGuardRuleInput(
	input: unknown,
): { ok: true; value: GuardRuleInput } | { ok: false; error: string } {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Invalid rule" };
	const raw = input as Record<string, unknown>;
	const name = typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > 120) return { ok: false, error: "Name must be 1-120 characters" };
	const scope = GUARD_SCOPES.includes(raw.scope as GuardScope) ? (raw.scope as GuardScope) : "all";
	// Monitor is the default action; anything unrecognised stays monitor
	// rather than accidentally blocking people's mail.
	const action = GUARD_ACTIONS.includes(raw.action as GuardAction) ? (raw.action as GuardAction) : "monitor";
	const enabled = raw.enabled === undefined ? true : raw.enabled === true;
	const minCount =
		typeof raw.minCount === "number" && Number.isFinite(raw.minCount)
			? Math.max(1, Math.min(1000, Math.floor(raw.minCount)))
			: 1;
	if (!Array.isArray(raw.detectors) || raw.detectors.length < 1 || raw.detectors.length > 20) {
		return { ok: false, error: "A rule needs 1-20 detectors" };
	}
	const detectors: GuardDetector[] = [];
	for (const entry of raw.detectors) {
		if (!entry || typeof entry !== "object") return { ok: false, error: "Invalid detector" };
		const detector = entry as Record<string, unknown>;
		if (!GUARD_DETECTOR_KINDS.includes(detector.kind as GuardDetectorKind)) {
			return { ok: false, error: `Unknown detector kind: ${String(detector.kind)}` };
		}
		const kind = detector.kind as GuardDetectorKind;
		if (kind === "keyword") {
			const keyword = typeof detector.keyword === "string" ? detector.keyword.trim() : "";
			if (keyword.length < 2 || keyword.length > GUARD_MAX_KEYWORD_CHARS) {
				return { ok: false, error: `Keyword must be 2-${GUARD_MAX_KEYWORD_CHARS} characters` };
			}
			detectors.push({ kind, keyword });
		} else if (kind === "regex") {
			const pattern = typeof detector.pattern === "string" ? detector.pattern : "";
			const flags = typeof detector.flags === "string" ? detector.flags : "";
			const checked = validateCustomRegex(pattern, flags);
			if (!checked.ok) return { ok: false, error: checked.error };
			detectors.push({ kind, pattern, flags: checked.flags });
		} else {
			detectors.push({ kind });
		}
	}
	return { ok: true, value: { name, enabled, scope, action, detectors, minCount } };
}
