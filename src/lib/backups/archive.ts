import crypto from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { exportDatabaseRecords, parseDatabaseBackup } from "./export";
import { previewUploadedBackup, restoreWithChoices } from "./restore-service";
import type { RestoreChoices, RestorePreview } from "./preview";

/**
 * Full-workspace backup archive (`.owbackup.tar.gz`, optionally password-encrypted).
 *
 * The database-only backup document lists object-storage keys but does not carry the
 * objects, so it cannot restore a fresh installation on its own. This archive wraps
 * that document together with every referenced blob and a manifest with SHA-256
 * checksums, so one file is enough for disaster recovery.
 *
 * Secrets: the database document contains password hashes and stored tokens, so the
 * archive must be treated as a secret. With a password it is encrypted with
 * AES-256-GCM (scrypt KDF); without one it is plain gzip. Server environment secrets
 * (DRIVE_ENCRYPTION_KEY, provider keys) are never included — see docs/backups.md.
 * EPENC1 blobs are stored as-is (ciphertext); the manifest carries a fingerprint of
 * the drive encryption key so a restore can warn when the key differs.
 */

export const FULL_BACKUP_FORMAT = "open-workspace-full-backup";
const ENCRYPTED_MAGIC = Buffer.from("OWBACKUP1\n", "ascii");
/** In-memory archive; larger workspaces should back up object storage separately. */
export const FULL_BACKUP_MAX_BYTES = 512 * 1024 * 1024;

export type FullBackupManifestEntry = { path: string; size: number; sha256: string };
export type FullBackupManifest = {
	format: typeof FULL_BACKUP_FORMAT;
	version: 1;
	createdAt: string;
	appVersion: string | null;
	database: { tables: number; rows: number };
	blobs: { count: number; bytes: number; missing: string[] };
	/** SHA-256 fingerprint of the derived EPENC1 key; never the key itself. */
	driveEncryptionKeyFingerprint: string;
	entries: FullBackupManifestEntry[];
};

export type FullBackupArchive = {
	manifest: FullBackupManifest;
	database: Uint8Array;
	blobs: Map<string, Uint8Array>;
};

const sha256 = (data: Uint8Array) => crypto.createHash("sha256").update(data).digest("hex");

/** Same derivation as src/lib/drive/encryption.ts, fingerprinted so the key never leaves the server. */
export function driveEncryptionKeyFingerprint(env?: Record<string, unknown>): string {
	const raw =
		env?.DRIVE_ENCRYPTION_KEY ?? process.env.DRIVE_ENCRYPTION_KEY ??
		env?.BACKUP_RECOVERY_SECRET ?? process.env.BACKUP_RECOVERY_SECRET ??
		env?.EP_SETUP_TOKEN ?? process.env.EP_SETUP_TOKEN ??
		"open-workspace-default-drive-key";
	const key = crypto.createHash("sha256").update(`ep-drive-enc-v1:${String(raw)}`).digest();
	return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

// --- minimal ustar writer/reader (no new dependency) ---

function tarHeader(path: string, size: number): Buffer {
	const header = Buffer.alloc(512, 0);
	header.write(path.slice(0, 100), 0, 100, "utf8");
	header.write("0000644\0", 100, 8, "ascii");
	header.write("0000000\0", 108, 8, "ascii");
	header.write("0000000\0", 116, 8, "ascii");
	header.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
	header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136, 12, "ascii");
	header.write("        ", 148, 8, "ascii");
	header.write("0", 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	if (path.length > 100) {
		// ustar prefix field holds the leading part of long paths.
		const cut = path.indexOf("/", path.length - 101);
		if (cut <= 0 || cut > 155) throw new Error(`Backup path too long: ${path}`);
		header.fill(0, 0, 100);
		header.write(path.slice(cut + 1), 0, 100, "utf8");
		header.write(path.slice(0, cut), 345, 155, "utf8");
	}
	let checksum = 0;
	for (const byte of header) checksum += byte;
	header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
	return header;
}

export function packTarGz(files: Map<string, Uint8Array>): Uint8Array {
	const chunks: Buffer[] = [];
	for (const [path, data] of files) {
		chunks.push(tarHeader(path, data.byteLength), Buffer.from(data));
		const padding = (512 - (data.byteLength % 512)) % 512;
		if (padding) chunks.push(Buffer.alloc(padding, 0));
	}
	chunks.push(Buffer.alloc(1024, 0));
	return gzipSync(Buffer.concat(chunks));
}

export function unpackTarGz(content: Uint8Array): Map<string, Uint8Array> {
	let tar: Buffer;
	try {
		tar = gunzipSync(content);
	} catch {
		throw new Error("Backup archive is not a valid gzip file");
	}
	const files = new Map<string, Uint8Array>();
	let offset = 0;
	while (offset + 512 <= tar.byteLength) {
		const header = tar.subarray(offset, offset + 512);
		if (header.every((byte) => byte === 0)) break;
		const name = Buffer.from(header.subarray(0, 100)).toString("utf8").replace(/\0.*$/, "");
		const prefix = Buffer.from(header.subarray(345, 500)).toString("utf8").replace(/\0.*$/, "");
		const path = prefix ? `${prefix}/${name}` : name;
		const size = Number.parseInt(Buffer.from(header.subarray(124, 136)).toString("ascii").replace(/\0.*$/, "").trim() || "0", 8);
		if (!path || path.includes("..") || path.startsWith("/")) throw new Error(`Backup archive contains an unsafe path: ${path}`);
		if (!Number.isFinite(size) || size < 0 || offset + 512 + size > tar.byteLength) throw new Error("Backup archive is truncated or corrupt");
		files.set(path, new Uint8Array(tar.subarray(offset + 512, offset + 512 + size)));
		offset += 512 + Math.ceil(size / 512) * 512;
	}
	if (!files.size) throw new Error("Backup archive is empty");
	return files;
}

// --- optional password encryption ---

function encryptArchive(plain: Uint8Array, password: string): Uint8Array {
	const salt = crypto.randomBytes(16);
	const iv = crypto.randomBytes(12);
	const key = crypto.scryptSync(password, salt, 32);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
	return new Uint8Array(Buffer.concat([ENCRYPTED_MAGIC, salt, iv, cipher.getAuthTag(), encrypted]));
}

function decryptArchive(content: Uint8Array, password?: string): Uint8Array {
	const buffer = Buffer.from(content);
	if (!buffer.subarray(0, ENCRYPTED_MAGIC.byteLength).equals(ENCRYPTED_MAGIC)) return content;
	if (!password) throw new Error("This backup is password-encrypted; enter the backup password");
	const salt = buffer.subarray(ENCRYPTED_MAGIC.byteLength, ENCRYPTED_MAGIC.byteLength + 16);
	const iv = buffer.subarray(ENCRYPTED_MAGIC.byteLength + 16, ENCRYPTED_MAGIC.byteLength + 28);
	const tag = buffer.subarray(ENCRYPTED_MAGIC.byteLength + 28, ENCRYPTED_MAGIC.byteLength + 44);
	const data = buffer.subarray(ENCRYPTED_MAGIC.byteLength + 44);
	const key = crypto.scryptSync(password, salt, 32);
	const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
	decipher.setAuthTag(tag);
	try {
		return new Uint8Array(Buffer.concat([decipher.update(data), decipher.final()]));
	} catch {
		throw new Error("Wrong backup password or the archive is corrupt");
	}
}

export const isEncryptedFullBackup = (content: Uint8Array) =>
	Buffer.from(content).subarray(0, ENCRYPTED_MAGIC.byteLength).equals(ENCRYPTED_MAGIC);

// --- create / parse / restore ---

export async function createFullBackup(
	env: CloudflareEnv,
	options: { password?: string } = {},
): Promise<{ bytes: Uint8Array; filename: string; manifest: FullBackupManifest }> {
	const db = env.DB_PRIMARY ?? env.DB;
	const database = await exportDatabaseRecords(db);
	const document = parseDatabaseBackup(database.buffer.slice(database.byteOffset, database.byteOffset + database.byteLength) as ArrayBuffer);
	const keys = [...new Set(Object.values(document.files ?? {}).flatMap((entry) => entry.keys))];
	const blobs = new Map<string, Uint8Array>();
	const missing: string[] = [];
	let blobBytes = 0;
	for (const key of keys) {
		const object = await env.BUCKET.get(key).catch(() => null);
		if (!object) {
			missing.push(key);
			continue;
		}
		const data = new Uint8Array(await object.arrayBuffer());
		blobs.set(key, data);
		blobBytes += data.byteLength;
		if (blobBytes + database.byteLength > FULL_BACKUP_MAX_BYTES) {
			throw new Error("Workspace is too large for a single-file full backup (512 MB limit); back up object storage separately and use the database backup");
		}
	}
	const files = new Map<string, Uint8Array>([["database.json", database]]);
	for (const [key, data] of blobs) files.set(`blobs/${key}`, data);
	const rows = Object.values(document.tables).reduce((sum, table) => sum + (table?.length ?? 0), 0);
	const manifest: FullBackupManifest = {
		format: FULL_BACKUP_FORMAT,
		version: 1,
		createdAt: new Date().toISOString(),
		appVersion: document.header?.mailflare ?? null,
		database: { tables: Object.keys(document.tables).length, rows },
		blobs: { count: blobs.size, bytes: blobBytes, missing },
		driveEncryptionKeyFingerprint: driveEncryptionKeyFingerprint(env as unknown as Record<string, unknown>),
		entries: [...files].map(([path, data]) => ({ path, size: data.byteLength, sha256: sha256(data) })),
	};
	files.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifest, null, 2)));
	const packed = packTarGz(files);
	const bytes = options.password ? encryptArchive(packed, options.password) : packed;
	const stamp = manifest.createdAt.replace(/[:.]/g, "-").slice(0, 19);
	return { bytes, filename: `open-workspace-full-backup-${stamp}.owbackup.tar.gz${options.password ? ".enc" : ""}`, manifest };
}

/** Parses and verifies an archive: manifest shape, every entry present, sizes and SHA-256 checksums. */
export function parseFullBackup(content: Uint8Array, password?: string): FullBackupArchive {
	if (content.byteLength > FULL_BACKUP_MAX_BYTES) throw new Error("Backup archive exceeds the 512 MB limit");
	const files = unpackTarGz(decryptArchive(content, password));
	const manifestBytes = files.get("manifest.json");
	if (!manifestBytes) throw new Error("Backup archive has no manifest.json — not a full-workspace backup");
	let manifest: FullBackupManifest;
	try {
		manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as FullBackupManifest;
	} catch {
		throw new Error("Backup manifest is not valid JSON");
	}
	if (manifest.format !== FULL_BACKUP_FORMAT || manifest.version !== 1) {
		throw new Error("Unsupported full-backup format or version");
	}
	for (const entry of manifest.entries ?? []) {
		const data = files.get(entry.path);
		if (!data) throw new Error(`Backup archive is missing ${entry.path}`);
		if (data.byteLength !== entry.size || sha256(data) !== entry.sha256) {
			throw new Error(`Backup checksum mismatch for ${entry.path} — the archive is corrupt`);
		}
	}
	const database = files.get("database.json");
	if (!database) throw new Error("Backup archive has no database.json");
	// Validate the database document before anything is written.
	parseDatabaseBackup(database.buffer.slice(database.byteOffset, database.byteOffset + database.byteLength) as ArrayBuffer);
	const blobs = new Map<string, Uint8Array>();
	for (const [path, data] of files) if (path.startsWith("blobs/")) blobs.set(path.slice("blobs/".length), data);
	return { manifest, database, blobs };
}

export type FullBackupPreview = {
	manifest: FullBackupManifest;
	preview: RestorePreview;
	driveKeyMatches: boolean;
};

export async function previewFullBackup(env: CloudflareEnv, content: Uint8Array, password?: string): Promise<FullBackupPreview> {
	const archive = parseFullBackup(content, password);
	const preview = await previewUploadedBackup(
		env,
		archive.database.buffer.slice(archive.database.byteOffset, archive.database.byteOffset + archive.database.byteLength) as ArrayBuffer,
	);
	return {
		manifest: archive.manifest,
		preview,
		driveKeyMatches: archive.manifest.driveEncryptionKeyFingerprint === driveEncryptionKeyFingerprint(env as unknown as Record<string, unknown>),
	};
}

/**
 * Restores a full archive. Blobs are written first (idempotent puts of the exact
 * bytes the database rows will reference), then the database restore runs with its
 * existing preview/choices and pre-restore safety backup. If the database step
 * fails, extra blobs are harmless orphans and the safety backup can be restored.
 */
export async function restoreFullBackup(
	env: CloudflareEnv,
	content: Uint8Array,
	options: { password?: string; choices?: RestoreChoices } = {},
): Promise<{ safetyBackupKey: string; migrations: string[]; missingFiles: string[]; blobsRestored: number; driveKeyMatches: boolean }> {
	const archive = parseFullBackup(content, options.password);
	for (const [key, data] of archive.blobs) {
		await env.BUCKET.put(key, data);
	}
	const result = await restoreWithChoices(
		env,
		archive.database.buffer.slice(archive.database.byteOffset, archive.database.byteOffset + archive.database.byteLength) as ArrayBuffer,
		options.choices ?? {},
	);
	return {
		...result,
		blobsRestored: archive.blobs.size,
		driveKeyMatches: archive.manifest.driveEncryptionKeyFingerprint === driveEncryptionKeyFingerprint(env as unknown as Record<string, unknown>),
	};
}
