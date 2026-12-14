import crypto from "node:crypto";

const MAGIC = Buffer.from("EPENC1", "ascii");
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export type DriveEncryptionMode = "off" | "all" | "selected";

export type DriveEncryptionPolicy = {
	mode: DriveEncryptionMode;
	userIds: string[];
	updatedAt: number | null;
};

type EncDb = Pick<D1Database, "prepare">;

function deriveKey(env?: CloudflareEnv | Record<string, string | undefined>): Buffer {
	const raw =
		(env as Record<string, unknown> | undefined)?.DRIVE_ENCRYPTION_KEY ??
		process.env.DRIVE_ENCRYPTION_KEY ??
		(env as Record<string, unknown> | undefined)?.BACKUP_RECOVERY_SECRET ??
		process.env.BACKUP_RECOVERY_SECRET ??
		(env as Record<string, unknown> | undefined)?.EP_SETUP_TOKEN ??
		process.env.EP_SETUP_TOKEN ??
		"open-workspace-default-drive-key";
	return crypto.createHash("sha256").update(`ep-drive-enc-v1:${String(raw)}`).digest();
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
	const key = deriveKey(env);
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
	const key = deriveKey(env);
	const buf = Buffer.from(data);
	const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_LENGTH);
	const tag = buf.subarray(MAGIC.length + IV_LENGTH, MAGIC.length + IV_LENGTH + TAG_LENGTH);
	const ciphertext = buf.subarray(MAGIC.length + IV_LENGTH + TAG_LENGTH);
	const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
	decipher.setAuthTag(tag);
	return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
}

export async function ensureDriveEncryptionTable(db: EncDb): Promise<void> {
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
}

export async function getDriveEncryptionPolicy(db: EncDb | undefined): Promise<DriveEncryptionPolicy> {
	if (!db) return { mode: "off", userIds: [], updatedAt: null };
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
	} catch {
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
