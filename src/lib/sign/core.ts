/*
 * OpenSign core: the pure rules of a signature request — validation, the
 * request/signer state machines, signer ordering, external-access tokens and
 * e-mail codes, the audit hash-chain, reminder timing and rate limits.
 *
 * Nothing here touches the database, mail or PDF rendering, so the whole
 * module is unit-tested directly (tests/wave2-sign.test.mjs). The service
 * layer (service.ts) applies these rules to stored rows; every check fails
 * closed — an unknown status, a malformed field or an expired token never
 * lets a signature through.
 *
 * Legal note: this is a *simple* electronic signature (drawn/typed mark +
 * authenticated session or e-mailed code + audit trail). It is not an
 * advanced/qualified signature under eIDAS and carries no certificate from a
 * trust-service provider.
 */

export type SignMode = "sequential" | "parallel";
export type SignRequestStatus = "pending" | "completed" | "declined" | "cancelled" | "expired";
export type SignerStatus = "pending" | "signed" | "declined" | "cancelled";
export type SignFieldType = "signature" | "date" | "text" | "checkbox";

export const SIGN_MAX_SIGNERS = 20;
export const SIGN_MAX_FIELDS = 200;
export const SIGN_MAX_PDF_BYTES = 50 * 1024 * 1024;
export const SIGN_MAX_PAGES = 500;
export const SIGN_DEFAULT_EXPIRY_DAYS = 30;
export const SIGN_MAX_EXPIRY_DAYS = 90;
export const SIGN_DEFAULT_REMINDER_DAYS = 3;
export const SIGN_MAX_REMINDERS = 10;
/** A manually sent reminder may not repeat more often than this per signer. */
export const SIGN_MANUAL_REMINDER_MIN_MS = 15 * 60 * 1000;
export const SIGN_CODE_TTL_MS = 15 * 60 * 1000;
export const SIGN_CODE_MAX_ATTEMPTS = 5;
export const SIGN_CODE_REQUEST_MAX = 5;
export const SIGN_CODE_REQUEST_WINDOW_MS = 15 * 60 * 1000;
export const SIGN_GRANT_TTL_MS = 30 * 60 * 1000;
/** Drawn/typed signature PNGs are small; anything larger is not a signature. */
export const SIGN_MAX_SIGNATURE_PNG_BYTES = 512 * 1024;

export type SignFieldInput = {
	/** Index into the signers array of the same create payload. */
	signerIndex: number;
	type: SignFieldType;
	/** 1-based page number. */
	page: number;
	/** Fractions of the page size, origin at the top-left corner. */
	x: number;
	y: number;
	w: number;
	h: number;
	required: boolean;
	label: string;
};

export type SignerInput = { name: string; email: string };

export type CreateSignRequestInput = {
	title: string;
	message: string;
	mode: SignMode;
	expiresInDays: number;
	reminderDays: number;
	signers: SignerInput[];
	fields: SignFieldInput[];
};

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export function normalizeSignEmail(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const email = value.trim().toLowerCase();
	return email.length <= 320 && EMAIL_RE.test(email) ? email : null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number | null {
	if (value === undefined || value === null || value === "") return fallback;
	const parsed = typeof value === "number" ? value : Number(value);
	if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
	return parsed;
}

/**
 * Validates a create payload (document source is checked by the service,
 * which knows the page count). Field geometry is page-relative so it holds
 * at any render scale; every signer must own at least one signature field,
 * otherwise they could "sign" without leaving a mark on the document.
 */
export function validateCreateSignRequest(body: Record<string, unknown>, pageCount?: number): Result<CreateSignRequestInput> {
	const title = typeof body.title === "string" ? body.title.trim() : "";
	if (!title || title.length > 200) return { ok: false, error: "Title is required (at most 200 characters)" };
	const message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
	const mode = body.mode === undefined ? "sequential" : body.mode;
	if (mode !== "sequential" && mode !== "parallel") return { ok: false, error: "Mode must be sequential or parallel" };
	const expiresInDays = clampInt(body.expiresInDays, SIGN_DEFAULT_EXPIRY_DAYS, 1, SIGN_MAX_EXPIRY_DAYS);
	if (expiresInDays === null) return { ok: false, error: `Expiry must be 1 to ${SIGN_MAX_EXPIRY_DAYS} days` };
	const reminderDays = clampInt(body.reminderDays, SIGN_DEFAULT_REMINDER_DAYS, 0, 30);
	if (reminderDays === null) return { ok: false, error: "Reminder interval must be 0 (off) to 30 days" };

	if (!Array.isArray(body.signers) || body.signers.length < 1 || body.signers.length > SIGN_MAX_SIGNERS) {
		return { ok: false, error: `Add 1 to ${SIGN_MAX_SIGNERS} signers` };
	}
	const signers: SignerInput[] = [];
	const seenEmails = new Set<string>();
	for (const raw of body.signers) {
		const entry = (raw ?? {}) as Record<string, unknown>;
		const name = typeof entry.name === "string" ? entry.name.trim() : "";
		const email = normalizeSignEmail(entry.email);
		if (!name || name.length > 120) return { ok: false, error: "Every signer needs a name" };
		if (!email) return { ok: false, error: "Every signer needs a valid e-mail address" };
		if (seenEmails.has(email)) return { ok: false, error: `Duplicate signer e-mail: ${email}` };
		seenEmails.add(email);
		signers.push({ name, email });
	}

	if (!Array.isArray(body.fields) || body.fields.length < 1 || body.fields.length > SIGN_MAX_FIELDS) {
		return { ok: false, error: `Place 1 to ${SIGN_MAX_FIELDS} fields` };
	}
	const fields: SignFieldInput[] = [];
	for (const raw of body.fields) {
		const entry = (raw ?? {}) as Record<string, unknown>;
		const signerIndex = entry.signerIndex;
		if (!Number.isInteger(signerIndex) || (signerIndex as number) < 0 || (signerIndex as number) >= signers.length) {
			return { ok: false, error: "A field belongs to an unknown signer" };
		}
		const type = entry.type;
		if (type !== "signature" && type !== "date" && type !== "text" && type !== "checkbox") {
			return { ok: false, error: "Unknown field type" };
		}
		const page = entry.page;
		if (!Number.isInteger(page) || (page as number) < 1 || (pageCount !== undefined && (page as number) > pageCount)) {
			return { ok: false, error: "A field is placed on a page that does not exist" };
		}
		const geometry = ["x", "y", "w", "h"].map((key) => entry[key]);
		if (!geometry.every((value) => typeof value === "number" && Number.isFinite(value))) {
			return { ok: false, error: "Field position is missing" };
		}
		const [x, y, w, h] = geometry as number[];
		if (x < 0 || y < 0 || w < 0.01 || h < 0.005 || x + w > 1.001 || y + h > 1.001) {
			return { ok: false, error: "A field lies outside the page" };
		}
		fields.push({
			signerIndex: signerIndex as number,
			type,
			page: page as number,
			x,
			y,
			w: Math.min(w, 1 - x),
			h: Math.min(h, 1 - y),
			// A signature field is always required; the rest follow the payload.
			required: type === "signature" ? true : entry.required !== false,
			label: typeof entry.label === "string" ? entry.label.trim().slice(0, 120) : "",
		});
	}
	for (let index = 0; index < signers.length; index += 1) {
		if (!fields.some((field) => field.signerIndex === index && field.type === "signature")) {
			return { ok: false, error: `Signer ${signers[index].name} has no signature field` };
		}
	}
	return { ok: true, value: { title, message, mode, expiresInDays, reminderDays, signers, fields } };
}

/* ------------------------------------------------------------ state machines */

const REQUEST_TRANSITIONS: Record<SignRequestStatus, SignRequestStatus[]> = {
	pending: ["completed", "declined", "cancelled", "expired"],
	completed: [],
	declined: [],
	cancelled: [],
	expired: [],
};

export function canTransitionRequest(from: string, to: SignRequestStatus): boolean {
	return (REQUEST_TRANSITIONS[from as SignRequestStatus] ?? []).includes(to);
}

const SIGNER_TRANSITIONS: Record<SignerStatus, SignerStatus[]> = {
	pending: ["signed", "declined", "cancelled"],
	signed: [],
	declined: [],
	cancelled: [],
};

export function canTransitionSigner(from: string, to: SignerStatus): boolean {
	return (SIGNER_TRANSITIONS[from as SignerStatus] ?? []).includes(to);
}

export type SignerOrderState = { id: string; sortOrder: number; status: string };

/**
 * Signers who may sign right now. Parallel: every pending signer.
 * Sequential: only the first pending signer, and only while everyone before
 * them has signed (a decline/cancel ends the request, so nobody after a
 * non-signed predecessor is ever active).
 */
export function activeSignerIds(signers: SignerOrderState[], mode: SignMode): string[] {
	const ordered = [...signers].sort((a, b) => a.sortOrder - b.sortOrder);
	if (mode === "parallel") return ordered.filter((signer) => signer.status === "pending").map((signer) => signer.id);
	for (const signer of ordered) {
		if (signer.status === "signed") continue;
		return signer.status === "pending" ? [signer.id] : [];
	}
	return [];
}

export function isSignerTurn(signers: SignerOrderState[], mode: SignMode, signerId: string): boolean {
	return activeSignerIds(signers, mode).includes(signerId);
}

/** Request outcome after a signer action, or null while it stays pending. */
export function requestOutcomeAfter(signers: SignerOrderState[]): SignRequestStatus | null {
	if (signers.some((signer) => signer.status === "declined")) return "declined";
	if (signers.length > 0 && signers.every((signer) => signer.status === "signed")) return "completed";
	return null;
}

export function isRequestExpired(status: string, expiresAt: number, now: number): boolean {
	return status === "pending" && expiresAt <= now;
}

/* ------------------------------------------------------------------- values */

export type SignFieldValue = {
	/** signature: drawn|typed; the PNG is what gets stamped either way. */
	kind?: string;
	pngBase64?: string;
	typedName?: string;
	text?: string;
	checked?: boolean;
};

export type StoredSignField = SignFieldInput & { id: string };

/** Decoded byte length of a base64 string, or -1 when it is not valid base64. */
export function base64ByteLength(value: string): number {
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return -1;
	const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
	return (value.length / 4) * 3 - padding;
}

export function isPngBase64(value: string): boolean {
	// PNG magic \x89PNG\r\n\x1a\n in base64 starts with iVBORw0KGgo.
	return value.startsWith("iVBORw0KGgo") && base64ByteLength(value) > 0;
}

/**
 * Checks the values a signer submitted for *their own* fields. Date fields
 * are filled by the server at signing time, so they need no value. Unknown
 * field ids are rejected rather than ignored: a signer must not be able to
 * write into another signer's fields by guessing ids.
 */
export function validateFieldValues(
	fields: StoredSignField[],
	values: Record<string, unknown>,
): Result<Record<string, SignFieldValue>> {
	const known = new Set(fields.map((field) => field.id));
	for (const id of Object.keys(values)) {
		if (!known.has(id)) return { ok: false, error: "Unknown field in the submitted values" };
	}
	const clean: Record<string, SignFieldValue> = {};
	for (const field of fields) {
		const raw = (values[field.id] ?? {}) as Record<string, unknown>;
		if (field.type === "signature") {
			const png = typeof raw.pngBase64 === "string" ? raw.pngBase64 : "";
			const bytes = base64ByteLength(png);
			if (!isPngBase64(png) || bytes > SIGN_MAX_SIGNATURE_PNG_BYTES) {
				return { ok: false, error: "A signature image is missing or too large" };
			}
			const kind = raw.kind === "typed" ? "typed" : "drawn";
			const typedName = typeof raw.typedName === "string" ? raw.typedName.trim().slice(0, 120) : "";
			if (kind === "typed" && !typedName) return { ok: false, error: "Type your name for a typed signature" };
			clean[field.id] = { kind, pngBase64: png, typedName };
		} else if (field.type === "text") {
			const text = typeof raw.text === "string" ? raw.text.trim().slice(0, 500) : "";
			if (field.required && !text) return { ok: false, error: `Field "${field.label || "Text"}" is required` };
			clean[field.id] = { text };
		} else if (field.type === "checkbox") {
			const checked = raw.checked === true;
			if (field.required && !checked) return { ok: false, error: `Field "${field.label || "Checkbox"}" must be checked` };
			clean[field.id] = { checked };
		} else {
			clean[field.id] = {};
		}
	}
	return { ok: true, value: clean };
}

/* ------------------------------------------------------------- tokens/codes */

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 256 bits from the platform CSPRNG, URL-safe. Only its hash is stored. */
export function generateSignToken(): string {
	return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function isSignTokenFormat(token: string): boolean {
	return /^[A-Za-z0-9_-]{32,64}$/.test(token);
}

export function hashSignToken(token: string): Promise<string> {
	return sha256Hex(`ow-sign-token:${token}`);
}

/** Six-digit e-mail code, uniformly distributed (rejection sampling). */
export function generateAccessCode(): string {
	const limit = 4_294_000_000; // largest multiple of 1e6 below 2^32
	for (;;) {
		const value = crypto.getRandomValues(new Uint32Array(1))[0];
		if (value < limit) return String(value % 1_000_000).padStart(6, "0");
	}
}

export function hashAccessCode(signerId: string, code: string): Promise<string> {
	return sha256Hex(`ow-sign-code:${signerId}:${code}`);
}

export function isAccessCodeFormat(code: string): boolean {
	return /^\d{6}$/.test(code);
}

/** Constant-time-ish comparison for equal-length hex digests. */
export function timingSafeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length || a.length === 0) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
	return diff === 0;
}

/**
 * Short-lived grant proving the e-mail code was verified, carried in an
 * httpOnly cookie. Keyed by the stored token hash, so revoking/resending the
 * link (which rotates the hash) invalidates every outstanding grant.
 */
export async function signGrant(tokenHash: string, signerId: string, expiresAt: number): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(tokenHash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`ow-sign-grant:${signerId}:${expiresAt}`));
	const hex = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${signerId}.${expiresAt}.${hex}`;
}

export async function verifyGrant(tokenHash: string, signerId: string, grant: string | null | undefined, now: number): Promise<boolean> {
	if (!grant) return false;
	const parts = grant.split(".");
	if (parts.length !== 3 || parts[0] !== signerId) return false;
	const expiresAt = Number(parts[1]);
	if (!Number.isInteger(expiresAt) || expiresAt <= now) return false;
	const expected = await signGrant(tokenHash, signerId, expiresAt);
	return timingSafeEqualHex(expected.split(".")[2], parts[2]);
}

/* --------------------------------------------------------------- hash-chain */

export type SignEventLike = {
	seq: number;
	kind: string;
	actor: string;
	detail: string;
	createdAt: number;
	prevHash: string;
	hash: string;
};

export function genesisHash(requestId: string): Promise<string> {
	return sha256Hex(`ow-sign-genesis:${requestId}`);
}

/** Canonical event encoding; any change to a stored field breaks the chain. */
export function eventHashInput(prevHash: string, event: Omit<SignEventLike, "prevHash" | "hash">): string {
	return [prevHash, event.seq, event.kind, event.actor, event.detail, event.createdAt].join("|");
}

export function computeEventHash(prevHash: string, event: Omit<SignEventLike, "prevHash" | "hash">): Promise<string> {
	return sha256Hex(eventHashInput(prevHash, event));
}

/** Recomputes the whole chain; false on any gap, reorder or tampered field. */
export async function verifyEventChain(requestId: string, events: SignEventLike[]): Promise<boolean> {
	let prevHash = await genesisHash(requestId);
	const ordered = [...events].sort((a, b) => a.seq - b.seq);
	for (let index = 0; index < ordered.length; index += 1) {
		const event = ordered[index];
		if (event.seq !== index + 1 || event.prevHash !== prevHash) return false;
		if (!timingSafeEqualHex(await computeEventHash(prevHash, event), event.hash)) return false;
		prevHash = event.hash;
	}
	return true;
}

/* ---------------------------------------------------------- reminders/limits */

export type ReminderState = {
	requestStatus: string;
	signerStatus: string;
	/** Whether it is this signer's turn (sequential) / always true (parallel). */
	active: boolean;
	invitedAt: number | null;
	lastRemindedAt: number | null;
	reminderCount: number;
	reminderDays: number;
	expiresAt: number;
};

/** Automatic reminder due? Anchored on the last invitation/reminder sent. */
export function reminderDue(state: ReminderState, now: number): boolean {
	if (state.requestStatus !== "pending" || state.signerStatus !== "pending" || !state.active) return false;
	if (state.reminderDays <= 0 || state.reminderCount >= SIGN_MAX_REMINDERS) return false;
	if (state.expiresAt <= now) return false;
	if (state.invitedAt === null && state.lastRemindedAt === null) return false;
	const anchor = Math.max(state.invitedAt ?? 0, state.lastRemindedAt ?? 0);
	return now - anchor >= state.reminderDays * 86_400_000;
}

export function manualReminderAllowed(lastRemindedAt: number | null, now: number): boolean {
	return lastRemindedAt === null || now - lastRemindedAt >= SIGN_MANUAL_REMINDER_MIN_MS;
}

/** Sliding-window rate limit over past attempt timestamps (ms). */
export function rateLimitDecision(
	attempts: number[],
	now: number,
	windowMs: number,
	max: number,
): { allowed: boolean; retryAfterMs: number } {
	const inWindow = attempts.filter((at) => at > now - windowMs && at <= now).sort((a, b) => a - b);
	if (inWindow.length < max) return { allowed: true, retryAfterMs: 0 };
	return { allowed: false, retryAfterMs: inWindow[0] + windowMs - now };
}

/** Whether a stored e-mail code may still be tried. */
export function accessCodeUsable(
	stored: { codeHash: string | null; codeExpiresAt: number | null; codeAttempts: number },
	now: number,
): boolean {
	return !!stored.codeHash && stored.codeExpiresAt !== null && stored.codeExpiresAt > now && stored.codeAttempts < SIGN_CODE_MAX_ATTEMPTS;
}
