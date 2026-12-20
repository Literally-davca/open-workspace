import crypto from "node:crypto";

/**
 * Wave-1 mail features: mail merge (per-recipient personalisation from CSV)
 * and confidential mode (expiring, revocable secure link + access code).
 * Storage follows the lazy-ensure DDL pattern used by ep_mail_groups.
 */

type Wave1Db = Pick<D1Database, "prepare">;

// ---------------------------------------------------------------- mail merge

export type MergeRow = { email: string; fields: Record<string, string> };

export const MAX_MERGE_ROWS = 50;

/** Minimal RFC-4180-ish CSV split: quoted fields, embedded commas/newlines, CRLF. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const src = text.replace(/^\uFEFF/, "");
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (quoted) {
			if (ch === '"') {
				if (src[i + 1] === '"') { field += '"'; i++; }
				else quoted = false;
			} else field += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ",") { row.push(field); field = ""; }
		else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i++;
			row.push(field); field = "";
			if (row.some((cell) => cell.trim() !== "")) rows.push(row);
			row = [];
		} else field += ch;
	}
	row.push(field);
	if (row.some((cell) => cell.trim() !== "")) rows.push(row);
	return rows;
}

/**
 * Parses merge CSV. First row is the header and must contain an `email`
 * column; every other column becomes a `{{column}}` placeholder.
 * Throws with a user-readable message on bad input.
 */
export function parseMergeCsv(text: string): MergeRow[] {
	const rows = parseCsv(text);
	if (rows.length < 2) throw new Error("Mail merge CSV needs a header row and at least one recipient row");
	const headers = rows[0].map((header) => header.trim().toLowerCase());
	const emailIndex = headers.indexOf("email");
	if (emailIndex < 0) throw new Error("Mail merge CSV must have an \"email\" column");
	const result: MergeRow[] = [];
	for (const cells of rows.slice(1)) {
		const email = (cells[emailIndex] ?? "").trim().toLowerCase();
		if (!email) continue;
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Invalid email in mail merge CSV: ${email}`);
		const fields: Record<string, string> = {};
		headers.forEach((header, index) => {
			if (header) fields[header] = (cells[index] ?? "").trim();
		});
		fields.email = email;
		result.push({ email, fields });
	}
	if (result.length === 0) throw new Error("Mail merge CSV has no recipient rows");
	if (result.length > MAX_MERGE_ROWS) throw new Error(`Mail merge is limited to ${MAX_MERGE_ROWS} recipients per send`);
	return result;
}

function escapeHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Replaces `{{field}}` placeholders; unknown fields render empty. HTML values are escaped. */
export function renderMergeTemplate(template: string, fields: Record<string, string>, html = false): string {
	return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, name: string) => {
		const value = fields[name.toLowerCase()] ?? "";
		return html ? escapeHtml(value) : value;
	});
}

// ----------------------------------------------------------- confidential mode

export type ConfidentialMessage = {
	id: string;
	ownerUserId: string;
	recipient: string;
	subject: string;
	expiresAt: number;
	revokedAt: number | null;
	createdAt: number;
	views: number;
};

export async function ensureConfidentialTable(db: Wave1Db): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_confidential_messages (
				id TEXT PRIMARY KEY,
				owner_user_id TEXT NOT NULL,
				mailbox_id TEXT,
				recipient TEXT NOT NULL,
				subject TEXT NOT NULL,
				html_body TEXT,
				text_body TEXT,
				code_hash TEXT NOT NULL,
				expires_at BIGINT NOT NULL,
				revoked_at BIGINT,
				views INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
}

function hashCode(id: string, code: string): string {
	return crypto.createHash("sha256").update(`${id}:${code}`).digest("hex");
}

export function generateConfidentialCode(): string {
	return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export async function createConfidentialMessage(
	db: Wave1Db,
	input: {
		ownerUserId: string;
		mailboxId?: string | null;
		recipient: string;
		subject: string;
		html?: string | null;
		text?: string | null;
		expiresInDays: number;
	},
): Promise<{ id: string; code: string; expiresAt: number }> {
	await ensureConfidentialTable(db);
	const id = `cnf_${crypto.randomUUID().replace(/-/g, "")}`;
	const code = generateConfidentialCode();
	const now = Date.now();
	const days = Math.min(365, Math.max(1, Math.round(input.expiresInDays) || 7));
	const expiresAt = now + days * 24 * 60 * 60 * 1000;
	await db
		.prepare(
			`INSERT INTO ep_confidential_messages
			 (id, owner_user_id, mailbox_id, recipient, subject, html_body, text_body, code_hash, expires_at, revoked_at, views, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
		)
		.bind(id, input.ownerUserId, input.mailboxId ?? null, input.recipient.trim().toLowerCase(), input.subject, input.html ?? null, input.text ?? null, hashCode(id, code), expiresAt, now)
		.run();
	return { id, code, expiresAt };
}

export type ConfidentialAccess =
	| { ok: true; subject: string; html: string | null; text: string | null; expiresAt: number }
	| { ok: false; reason: "not_found" | "expired" | "revoked" | "bad_code" };

/** Verifies the access code and returns the content; expired/revoked never leak it. */
export async function openConfidentialMessage(db: Wave1Db, id: string, code: string): Promise<ConfidentialAccess> {
	await ensureConfidentialTable(db);
	const row = await db
		.prepare(
			`SELECT subject, html_body, text_body, code_hash, expires_at, revoked_at
			 FROM ep_confidential_messages WHERE id = ? LIMIT 1`,
		)
		.bind(id)
		.first<{ subject: string; html_body: string | null; text_body: string | null; code_hash: string; expires_at: number; revoked_at: number | null }>();
	if (!row) return { ok: false, reason: "not_found" };
	if (row.revoked_at) return { ok: false, reason: "revoked" };
	if (Number(row.expires_at) <= Date.now()) return { ok: false, reason: "expired" };
	const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
	const expected = fromHex(row.code_hash);
	const actual = fromHex(hashCode(id, code.trim()));
	if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
		return { ok: false, reason: "bad_code" };
	}
	await db.prepare(`UPDATE ep_confidential_messages SET views = views + 1 WHERE id = ?`).bind(id).run();
	return { ok: true, subject: row.subject, html: row.html_body, text: row.text_body, expiresAt: Number(row.expires_at) };
}

export async function listConfidentialMessages(db: Wave1Db, ownerUserId: string): Promise<ConfidentialMessage[]> {
	await ensureConfidentialTable(db);
	const { results } = await db
		.prepare(
			`SELECT id, owner_user_id, recipient, subject, expires_at, revoked_at, views, created_at
			 FROM ep_confidential_messages WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 100`,
		)
		.bind(ownerUserId)
		.all<{ id: string; owner_user_id: string; recipient: string; subject: string; expires_at: number; revoked_at: number | null; views: number; created_at: number }>();
	return (results ?? []).map((row) => ({
		id: row.id,
		ownerUserId: row.owner_user_id,
		recipient: row.recipient,
		subject: row.subject,
		expiresAt: Number(row.expires_at),
		revokedAt: row.revoked_at ? Number(row.revoked_at) : null,
		views: Number(row.views),
		createdAt: Number(row.created_at),
	}));
}

/** Revokes (owner only). Returns false when the message is not the owner's. */
export async function revokeConfidentialMessage(db: Wave1Db, id: string, ownerUserId: string): Promise<boolean> {
	await ensureConfidentialTable(db);
	const row = await db
		.prepare(`SELECT id FROM ep_confidential_messages WHERE id = ? AND owner_user_id = ? LIMIT 1`)
		.bind(id, ownerUserId)
		.first<{ id: string }>();
	if (!row) return false;
	await db
		.prepare(`UPDATE ep_confidential_messages SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
		.bind(Date.now(), id)
		.run();
	return true;
}
