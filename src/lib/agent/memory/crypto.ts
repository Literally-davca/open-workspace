import crypto from "node:crypto";

/*
 * Memory encryption, fail-closed like Drive encryption: memories are only
 * ever stored AES-256-GCM-encrypted under a dedicated strong key
 * (AI_MEMORY_ENCRYPTION_KEY, falling back to DRIVE_ENCRYPTION_KEY when the
 * operator already configured that one). Without a strong key the whole
 * memory feature reports itself unavailable and nothing is stored — there
 * is no plaintext mode and no derived-from-empty fallback.
 *
 * The user id is the GCM additional data, so a ciphertext row copied to
 * another account does not decrypt there.
 */

export const MEMORY_ENCRYPTION_MIN_KEY_LENGTH = 32;
const PREFIX = "epmem1:";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KNOWN_PLACEHOLDER_KEYS = new Set([
	"open-workspace-default-drive-key",
	"replace-with-random-32-byte-hex-key",
	"change-me",
	"changeme",
]);

export class MemoryEncryptionKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MemoryEncryptionKeyError";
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
	if (key.length < MEMORY_ENCRYPTION_MIN_KEY_LENGTH) return null;
	if (KNOWN_PLACEHOLDER_KEYS.has(key.toLowerCase())) return null;
	return key;
}

/** The key usable for memory encryption, or null when missing/weak. */
export function memoryEncryptionKey(env?: EnvLike): string | null {
	return strongKey(rawEnvValue(env, "AI_MEMORY_ENCRYPTION_KEY")) ?? strongKey(rawEnvValue(env, "DRIVE_ENCRYPTION_KEY"));
}

export function hasMemoryEncryptionKey(env?: EnvLike): boolean {
	return memoryEncryptionKey(env) !== null;
}

/** Human-readable reason memory is unavailable, or null when it can run. */
export function memoryEncryptionKeyProblem(env?: EnvLike): string | null {
	if (hasMemoryEncryptionKey(env)) return null;
	return `AI memory requires a dedicated AI_MEMORY_ENCRYPTION_KEY (or DRIVE_ENCRYPTION_KEY) of at least ${MEMORY_ENCRYPTION_MIN_KEY_LENGTH} characters in the server environment (generate one with: openssl rand -hex 32). Set it and restart the server, then enable memory. Memories are never stored unencrypted.`;
}

function deriveKey(raw: string): Buffer {
	return crypto.createHash("sha256").update(`ep-ai-memory-v1:${raw}`).digest();
}

function requireKey(env?: EnvLike): Buffer {
	const key = memoryEncryptionKey(env);
	if (!key) throw new MemoryEncryptionKeyError(memoryEncryptionKeyProblem(env) ?? "AI memory encryption key is not configured.");
	return deriveKey(key);
}

export function encryptMemoryText(plain: string, userId: string, env?: EnvLike): string {
	const iv = crypto.randomBytes(IV_LENGTH);
	const cipher = crypto.createCipheriv("aes-256-gcm", requireKey(env), iv);
	cipher.setAAD(Buffer.from(userId, "utf8"));
	const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
	return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export function decryptMemoryText(stored: string, userId: string, env?: EnvLike): string {
	if (!stored.startsWith(PREFIX)) throw new MemoryEncryptionKeyError("Stored memory is not in the encrypted format; refusing to read it.");
	const buf = Buffer.from(stored.slice(PREFIX.length), "base64");
	if (buf.length < IV_LENGTH + TAG_LENGTH) throw new MemoryEncryptionKeyError("Stored memory ciphertext is truncated.");
	const decipher = crypto.createDecipheriv("aes-256-gcm", requireKey(env), buf.subarray(0, IV_LENGTH));
	decipher.setAAD(Buffer.from(userId, "utf8"));
	decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
	try {
		return Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString("utf8");
	} catch {
		throw new MemoryEncryptionKeyError("Could not decrypt this memory: check AI_MEMORY_ENCRYPTION_KEY / DRIVE_ENCRYPTION_KEY matches the key it was stored with.");
	}
}
