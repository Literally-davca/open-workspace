import crypto from "node:crypto";

/*
 * TOTP secrets at rest, fail-closed like Drive/AI-memory encryption: a new
 * enrolment is only ever stored AES-256-GCM-encrypted under a dedicated
 * strong key (TOTP_ENCRYPTION_KEY, falling back to DRIVE_ENCRYPTION_KEY when
 * the operator already configured that one). Without a strong key enrolment
 * is refused with a clear error — never stored in plaintext, never under a
 * known default key.
 *
 * Secrets written before this existed are bare base32. They still verify
 * (locking existing users out would be worse), and `verifySecondFactor` /
 * enrolment confirmation re-encrypt them opportunistically once a key is
 * configured, so plaintext disappears on first successful use.
 *
 * The user id is the GCM additional data, so a ciphertext copied to another
 * account does not decrypt there.
 */

export const TOTP_ENCRYPTION_MIN_KEY_LENGTH = 32;
const PREFIX = "eptotp1:";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KNOWN_PLACEHOLDER_KEYS = new Set([
	"open-workspace-default-drive-key",
	"replace-with-random-32-byte-hex-key",
	"change-me",
	"changeme",
]);

export class TotpEncryptionKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TotpEncryptionKeyError";
	}
}

type EnvLike = CloudflareEnv | Record<string, string | undefined> | undefined;

function rawEnvValue(env: EnvLike, name: string): string | undefined {
	const fromEnv = (env as Record<string, unknown> | undefined)?.[name];
	if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv;
	const fromProcess = process.env[name];
	if (typeof fromProcess === "string" && fromProcess.trim() !== "") return fromProcess;
	return undefined;
}

function strongKey(raw: string | undefined): string | null {
	const key = raw?.trim() ?? "";
	if (key.length < TOTP_ENCRYPTION_MIN_KEY_LENGTH) return null;
	if (KNOWN_PLACEHOLDER_KEYS.has(key.toLowerCase())) return null;
	return key;
}

/** The key usable for TOTP secret encryption, or null when missing/weak. */
export function totpEncryptionKey(env?: EnvLike): string | null {
	return strongKey(rawEnvValue(env, "TOTP_ENCRYPTION_KEY")) ?? strongKey(rawEnvValue(env, "DRIVE_ENCRYPTION_KEY"));
}

export function hasTotpEncryptionKey(env?: EnvLike): boolean {
	return totpEncryptionKey(env) !== null;
}

/** Human-readable reason enrolment cannot store a secret, or null when it can. */
export function totpEncryptionKeyProblem(env?: EnvLike): string | null {
	if (hasTotpEncryptionKey(env)) return null;
	return `Two-factor authentication requires a dedicated TOTP_ENCRYPTION_KEY (or DRIVE_ENCRYPTION_KEY) of at least ${TOTP_ENCRYPTION_MIN_KEY_LENGTH} characters in the server environment (generate one with: openssl rand -hex 32). Set it and restart the server, then enrol again. TOTP secrets are never stored unencrypted.`;
}

function deriveKey(raw: string): Buffer {
	return crypto.createHash("sha256").update(`ep-totp-secret-v1:${raw}`).digest();
}

function requireKey(env?: EnvLike): Buffer {
	const key = totpEncryptionKey(env);
	if (!key) throw new TotpEncryptionKeyError(totpEncryptionKeyProblem(env) ?? "TOTP encryption key is not configured.");
	return deriveKey(key);
}

export function isEncryptedTotpSecret(stored: string | null | undefined): boolean {
	return typeof stored === "string" && stored.startsWith(PREFIX);
}

/** Encrypt a freshly generated base32 secret for storage. Throws without a strong key. */
export function encryptTotpSecret(secret: string, userId: string, env?: EnvLike): string {
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv("aes-256-gcm", requireKey(env), iv);
	cipher.setAAD(Buffer.from(userId, "utf8"));
	const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
	return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

/**
 * The usable base32 secret for a stored value. Encrypted values need the key
 * they were stored with; a legacy bare-base32 value is returned as-is so
 * existing enrolments keep working until they are upgraded. Anything else
 * (truncated/corrupt ciphertext, wrong key) throws — fail closed.
 */
export function decryptTotpSecret(stored: string, userId: string, env?: EnvLike): string {
	if (!stored.startsWith(PREFIX)) {
		if (!/^[A-Z2-7]+=*$/i.test(stored.trim())) {
			throw new TotpEncryptionKeyError("Stored TOTP secret is not in a recognised format; refusing to use it.");
		}
		return stored.trim().toUpperCase().replace(/=+$/, "");
	}
	const buf = Buffer.from(stored.slice(PREFIX.length), "base64");
	if (buf.length < IV_LENGTH + TAG_LENGTH) throw new TotpEncryptionKeyError("Stored TOTP secret ciphertext is truncated.");
	const decipher = crypto.createDecipheriv("aes-256-gcm", requireKey(env), buf.subarray(0, IV_LENGTH));
	decipher.setAAD(Buffer.from(userId, "utf8"));
	decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
	try {
		return Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString("utf8");
	} catch {
		throw new TotpEncryptionKeyError("Could not decrypt the TOTP secret: check TOTP_ENCRYPTION_KEY / DRIVE_ENCRYPTION_KEY matches the key it was stored with.");
	}
}

/**
 * The stored form a legacy plaintext secret should be upgraded to, or null
 * when it is already encrypted or no key is configured yet.
 */
export function upgradedTotpSecret(stored: string, userId: string, env?: EnvLike): string | null {
	if (isEncryptedTotpSecret(stored) || !hasTotpEncryptionKey(env)) return null;
	return encryptTotpSecret(decryptTotpSecret(stored, userId, env), userId, env);
}
