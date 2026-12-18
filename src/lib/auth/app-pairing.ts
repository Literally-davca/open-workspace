import { newId } from "@/lib/ids";

export const APP_PAIRING_TTL_MS = 5 * 60 * 1000; // 5 minutes

const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

let ensuredTable = false;

export async function ensureAppPairingTable(db: D1Database): Promise<void> {
	if (ensuredTable) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_app_pairing_tokens (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				short_code_hash TEXT NOT NULL UNIQUE,
				target_kind TEXT NOT NULL,
				expires_at BIGINT NOT NULL,
				consumed_at BIGINT,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	ensuredTable = true;
}

function randomBase64Url(byteLength = 32): string {
	const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function generateShortCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	let raw = "";
	for (const b of bytes) {
		raw += SHORT_CODE_ALPHABET[b % SHORT_CODE_ALPHABET.length];
	}
	return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export async function hashPairingCode(code: string): Promise<string> {
	const normalized = code.trim();
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(`ow-app-pairing:${normalized}`),
	);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeShortCode(raw: string): string {
	const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
	if (clean.length !== 8) return "";
	return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

export async function createAppPairingToken(
	db: D1Database,
	userId: string,
	targetKind: "desktop" | "mobile" = "desktop",
): Promise<{ token: string; shortCode: string; expiresAt: number }> {
	await ensureAppPairingTable(db);
	const now = Date.now();
	const expiresAt = now + APP_PAIRING_TTL_MS;
	const token = randomBase64Url(32);
	const shortCode = generateShortCode();
	const tokenHash = await hashPairingCode(token);
	const shortCodeHash = await hashPairingCode(shortCode);

	// Opportunistically prune expired tokens
	await db.prepare(`DELETE FROM ep_app_pairing_tokens WHERE expires_at < ?`).bind(now - 60_000).run().catch(() => undefined);

	await db
		.prepare(
			`INSERT INTO ep_app_pairing_tokens (id, user_id, token_hash, short_code_hash, target_kind, expires_at, consumed_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
		)
		.bind(newId("pair"), userId, tokenHash, shortCodeHash, targetKind, expiresAt, now)
		.run();

	return { token, shortCode, expiresAt };
}

/**
 * Atomically consumes a pairing token (either full URL token or 8-char short code).
 * Returns `{ userId, targetKind }` once, and `null` on any invalid, expired, or already-used code.
 */
export async function consumeAppPairingToken(
	db: D1Database,
	rawCode: string,
): Promise<{ userId: string; targetKind: string } | null> {
	await ensureAppPairingTable(db);
	const trimmed = rawCode.trim();
	if (!trimmed || trimmed.length > 128) return null;

	const shortNorm = normalizeShortCode(trimmed);
	const hash = await hashPairingCode(shortNorm || trimmed);
	const now = Date.now();

	const row = await db
		.prepare(
			`SELECT id, user_id, target_kind FROM ep_app_pairing_tokens
			 WHERE (token_hash = ? OR short_code_hash = ?)
			   AND consumed_at IS NULL
			   AND expires_at > ?
			 LIMIT 1`,
		)
		.bind(hash, hash, now)
		.first<{ id: string; user_id: string; target_kind: string }>();

	if (!row) return null;

	const updated = await db
		.prepare(
			`UPDATE ep_app_pairing_tokens
			 SET consumed_at = ?
			 WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
		)
		.bind(now, row.id, now)
		.run();

	if (!updated.meta.changes) return null;
	return { userId: row.user_id, targetKind: row.target_kind };
}
