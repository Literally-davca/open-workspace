import crypto from "node:crypto";
// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

const MAGIC = Buffer.from("EPENC1", "ascii");
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/**
 * Fail-closed key handling.
 *
 * New data is only ever encrypted with a dedicated, strong DRIVE_ENCRYPTION_KEY
 * (>= 32 characters). Empty/whitespace values count as unset — Docker Compose
 * historically injected DRIVE_ENCRYPTION_KEY="" which silently derived a
 * publicly known key from the empty string, and the old fallback chain ended
 * in a hard-coded default. Both are gone for encryption: encryptDriveBytes
 * throws DriveEncryptionKeyError instead of producing weakly-encrypted data.
 *
 * Decryption keeps read-only legacy fallbacks (empty string, the old default
 * constant, BACKUP_RECOVERY_SECRET / EP_SETUP_TOKEN derivations, and the raw
 * untrimmed configured values) so data written before this change stays
 * readable. Those candidates are tried only after the configured key fails
 * the GCM tag check, and are never used to encrypt.
 */
export const DRIVE_ENCRYPTION_MIN_KEY_LENGTH = 32;
/**
 * Largest file copy/save/restore will buffer in memory to (re-)encrypt it to
 * match the target owner's policy. Above this, an already-encrypted object is
 * copied byte for byte; a plaintext object is refused instead of being stored
 * unencrypted against policy.
 */
export const DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES = 100 * 1024 * 1024;
const LEGACY_DEFAULT_KEY = "open-workspace-default-drive-key";
const KNOWN_PLACEHOLDER_KEYS = new Set([
	LEGACY_DEFAULT_KEY,
	"replace-with-random-32-byte-hex-key",
	"change-me",
	"changeme",
]);

export class DriveEncryptionKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DriveEncryptionKeyError";
	}
}

export class DriveEncryptionPolicyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DriveEncryptionPolicyError";
	}
}

/** True for key/policy failures write callers should surface as a clear 503, not a bare 500. */
export function isDriveEncryptionError(error: unknown): error is DriveEncryptionKeyError | DriveEncryptionPolicyError {
	return error instanceof DriveEncryptionKeyError || error instanceof DriveEncryptionPolicyError;
}

export type DriveEncryptionMode = "off" | "all" | "selected";

export type DriveEncryptionPolicy = {
	mode: DriveEncryptionMode;
	userIds: string[];
	updatedAt: number | null;
};

type EncDb = Pick<D1Database, "prepare">;
type EnvLike = CloudflareEnv | Record<string, string | undefined> | undefined;

function rawEnvValue(env: EnvLike, name: string): string | undefined {
	const fromEnv = (env as Record<string, unknown> | undefined)?.[name];
	if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv;
	const fromProcess = process.env[name];
	if (typeof fromProcess === "string" && fromProcess.trim() !== "") return fromProcess;
	// Keep an explicitly-present raw value (even whitespace) for legacy decrypt.
	if (typeof fromEnv === "string") return fromEnv;
	if (typeof fromProcess === "string") return fromProcess;
	return undefined;
}

/** The dedicated key usable for new encryption, or null when missing/weak. */
export function strongDriveEncryptionKey(env?: EnvLike): string | null {
	const raw = rawEnvValue(env, "DRIVE_ENCRYPTION_KEY");
	const key = raw?.trim() ?? "";
	if (key.length < DRIVE_ENCRYPTION_MIN_KEY_LENGTH) return null;
	if (KNOWN_PLACEHOLDER_KEYS.has(key.toLowerCase())) return null;
	return key;
}

export function hasStrongDriveEncryptionKey(env?: EnvLike): boolean {
	return strongDriveEncryptionKey(env) !== null;
}

/** Human-readable reason encryption cannot be enabled, or null when it can. */
export function driveEncryptionKeyProblem(env?: EnvLike): string | null {
	if (hasStrongDriveEncryptionKey(env)) return null;
	return `Drive encryption requires a dedicated DRIVE_ENCRYPTION_KEY of at least ${DRIVE_ENCRYPTION_MIN_KEY_LENGTH} characters in the server environment (generate one with: openssl rand -hex 32). Set it and restart the server, then enable encryption.`;
}

function deriveKeyFrom(raw: string): Buffer {
	return crypto.createHash("sha256").update(`ep-drive-enc-v1:${raw}`).digest();
}

function encryptKey(env?: EnvLike): Buffer {
	const key = strongDriveEncryptionKey(env);
	if (!key) throw new DriveEncryptionKeyError(driveEncryptionKeyProblem(env) ?? "Drive encryption key is not configured.");
	return deriveKeyFrom(key);
}

/**
 * Candidate raw key materials for decryption, strongest first: the configured
 * dedicated key (trimmed, then raw as legacy code used it verbatim), the old
 * fallback secrets, then the publicly known legacy derivations (empty string
 * from Compose, hard-coded default). Read-only compatibility only.
 */
function decryptKeyCandidates(env?: EnvLike): Buffer[] {
	const raws: string[] = [];
	const push = (value: string | undefined) => {
		if (value !== undefined && !raws.includes(value)) raws.push(value);
	};
	const dedicated = rawEnvValue(env, "DRIVE_ENCRYPTION_KEY");
	push(dedicated?.trim() ? dedicated.trim() : undefined);
	push(dedicated);
	for (const name of ["BACKUP_RECOVERY_SECRET", "EP_SETUP_TOKEN"]) {
		const value = rawEnvValue(env, name);
		push(value?.trim() ? value.trim() : undefined);
		push(value);
	}
	push("");
	push(LEGACY_DEFAULT_KEY);
	return raws.map(deriveKeyFrom);
}

export function hasEncryptedDriveMagic(bytes: Uint8Array): boolean {
	if (bytes.byteLength < MAGIC.length) return false;
	for (let i = 0; i < MAGIC.length; i += 1) {
		if (bytes[i] !== MAGIC[i]) return false;
	}
	return true;
}

export function isEncryptedDrivePayload(bytes: Uint8Array): boolean {
	if (bytes.byteLength < MAGIC.length + IV_LENGTH + TAG_LENGTH) return false;
	return hasEncryptedDriveMagic(bytes);
}

export function encryptDriveBytes(
	plain: Uint8Array,
	env?: CloudflareEnv | Record<string, string | undefined>,
): Uint8Array {
	const key = encryptKey(env);
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
	const tag = cipher.getAuthTag();
	return new Uint8Array(Buffer.concat([MAGIC, iv, tag, encrypted]));
}

export function decryptDriveBytes(
	data: Uint8Array,
	env?: CloudflareEnv | Record<string, string | undefined>,
): Uint8Array {
	if (!isEncryptedDrivePayload(data)) return data;
	const buf = Buffer.from(data);
	const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_LENGTH);
	const tag = buf.subarray(MAGIC.length + IV_LENGTH, MAGIC.length + IV_LENGTH + TAG_LENGTH);
	const ciphertext = buf.subarray(MAGIC.length + IV_LENGTH + TAG_LENGTH);
	for (const key of decryptKeyCandidates(env)) {
		try {
			const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
			decipher.setAuthTag(tag);
			return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
		} catch {
			// Wrong candidate key: GCM tag mismatch, try the next legacy derivation.
		}
	}
	throw new DriveEncryptionKeyError(
		"Could not decrypt this file: no configured or legacy drive encryption key matches. Check DRIVE_ENCRYPTION_KEY (and the legacy BACKUP_RECOVERY_SECRET / EP_SETUP_TOKEN if the file predates a dedicated key).",
	);
}

export async function ensureDriveEncryptionTable(db: EncDb): Promise<void> {
	await ensureOnce(db, "ep_drive_encryption_settings", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_drive_encryption_settings (
					id TEXT PRIMARY KEY,
					mode TEXT NOT NULL DEFAULT 'off',
					user_ids TEXT NOT NULL DEFAULT '[]',
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
	});
}

/**
 * Reads the encryption policy. For reads (display, deciding whether existing
 * data needs decrypting) a DB failure degrades to "off" as before. For writes
 * (`forWrite: true`) it fails closed by throwing DriveEncryptionPolicyError:
 * silently treating a DB error as "off" would store plaintext the admin
 * believed was encrypted. Write callers must surface this as a 503.
 */
export async function getDriveEncryptionPolicy(
	db: EncDb | undefined,
	options?: { forWrite?: boolean },
): Promise<DriveEncryptionPolicy> {
	if (!db) {
		if (options?.forWrite) {
			throw new DriveEncryptionPolicyError("Drive encryption policy is unavailable (no database); refusing to store the file unencrypted.");
		}
		return { mode: "off", userIds: [], updatedAt: null };
	}
	try {
		await ensureDriveEncryptionTable(db);
		const row = await db
			.prepare(`SELECT mode, user_ids, updated_at FROM ep_drive_encryption_settings WHERE id = 'default' LIMIT 1`)
			.first<{ mode: string; user_ids: string; updated_at: number }>();
		if (!row) return { mode: "off", userIds: [], updatedAt: null };
		const mode: DriveEncryptionMode = row.mode === "all" || row.mode === "selected" ? row.mode : "off";
		let userIds: string[] = [];
		try {
			const parsed = JSON.parse(row.user_ids);
			if (Array.isArray(parsed)) userIds = parsed.filter((v): v is string => typeof v === "string");
		} catch {
			userIds = [];
		}
		return { mode, userIds, updatedAt: Number(row.updated_at) };
	} catch (error) {
		if (options?.forWrite) {
			throw new DriveEncryptionPolicyError(
				`Drive encryption policy could not be read (${error instanceof Error ? error.message : "database error"}); refusing to store the file unencrypted.`,
			);
		}
		return { mode: "off", userIds: [], updatedAt: null };
	}
}

export async function saveDriveEncryptionPolicy(
	db: EncDb,
	policy: { mode: DriveEncryptionMode; userIds?: string[] },
): Promise<DriveEncryptionPolicy> {
	await ensureDriveEncryptionTable(db);
	const userIds = [...new Set((policy.userIds ?? []).map((id) => id.trim()).filter(Boolean))];
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT id FROM ep_drive_encryption_settings WHERE id = 'default' LIMIT 1`)
		.first<{ id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_drive_encryption_settings SET mode = ?, user_ids = ?, updated_at = ? WHERE id = 'default'`)
			.bind(policy.mode, JSON.stringify(userIds), now)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_drive_encryption_settings (id, mode, user_ids, updated_at) VALUES ('default', ?, ?, ?)`)
			.bind(policy.mode, JSON.stringify(userIds), now)
			.run();
	}
	return { mode: policy.mode, userIds, updatedAt: now };
}

export function shouldEncryptDriveForUser(policy: DriveEncryptionPolicy, userId: string): boolean {
	if (policy.mode === "all") return true;
	if (policy.mode === "selected") return policy.userIds.includes(userId);
	return false;
}
