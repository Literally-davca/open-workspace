import { inflateRawSync } from "node:zlib";
import { crc32 } from "./zip";

/**
 * Whole shared-drive backup as a ZIP: export planning (folder structure,
 * limits) and a bounded, zip-slip-safe reader for restoring one. Entries are
 * buffered in memory like the bulk-download zip, so both directions cap the
 * file count and the total uncompressed size and fail with a clear error
 * instead of producing a partial archive.
 */

export const SHARED_DRIVE_BACKUP_MANIFEST = ".open-workspace-backup.json";
export const MAX_SHARED_DRIVE_BACKUP_FILES = 2000;
export const MAX_SHARED_DRIVE_BACKUP_BYTES = 200 * 1024 * 1024;
/** Compressed upload cap; a little above the uncompressed cap for stored entries. */
export const MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES = 210 * 1024 * 1024;
export const MAX_SHARED_DRIVE_BACKUP_DEPTH = 32;
/** Empty folders are entries too; cap them so export/restore stay bounded. */
export const MAX_SHARED_DRIVE_BACKUP_FOLDERS = 10_000;
const MAX_BACKUP_PATH_LENGTH = 1024;
/** Deflate bomb guard: one entry may not expand beyond this ratio (past 1 MiB). */
const MAX_BACKUP_RATIO = 200;

export type SharedDriveBackupManifest = {
	kind: "open-workspace-shared-drive-backup";
	version: 1;
	driveId: string;
	driveName: string;
	exportedAt: string;
	exportedBy: string;
	files: number;
	folders: number;
	totalBytes: number;
	skipped: string[];
};

export class SharedDriveBackupError extends Error {
	readonly code: "too_many_files" | "too_large" | "invalid_archive" | "unsafe_path" | "duplicate_path";
	constructor(code: SharedDriveBackupError["code"], message: string) {
		super(message);
		this.code = code;
	}
}

export type BackupPlanRow = {
	id: string;
	kind: string;
	name: string;
	parentId: string | null;
	size: number;
	trashedAt: Date | null;
	uploadId: string | null;
};

export type BackupPlanEntry<T extends BackupPlanRow> = { row: T; path: string };

/**
 * Relative archive paths for everything under a shared-drive root, folders
 * included (so empty folders survive). Trashed items and unfinished uploads
 * are left out and reported in `skipped`; exceeding a limit throws instead
 * of silently truncating the backup.
 */
export function planSharedDriveBackup<T extends BackupPlanRow>(
	rootId: string,
	descendants: T[],
	limits: { maxFiles?: number; maxBytes?: number } = {},
): { files: BackupPlanEntry<T>[]; folders: BackupPlanEntry<T>[]; skipped: string[]; totalBytes: number } {
	const maxFiles = limits.maxFiles ?? MAX_SHARED_DRIVE_BACKUP_FILES;
	const maxBytes = limits.maxBytes ?? MAX_SHARED_DRIVE_BACKUP_BYTES;
	const byId = new Map(descendants.map((row) => [row.id, row]));
	const skipped: string[] = [];
	const hidden = new Set<string>();
	// A trashed folder hides its whole subtree (only the folder is marked).
	// The visited set keeps a corrupt parent cycle from looping forever.
	for (const row of descendants) {
		let current: BackupPlanRow | undefined = row;
		const seen = new Set<string>();
		while (current && current.id !== rootId && !seen.has(current.id)) {
			seen.add(current.id);
			if (current.trashedAt) {
				hidden.add(row.id);
				break;
			}
			current = current.parentId ? byId.get(current.parentId) : undefined;
		}
	}
	const pathOf = (row: T): string => {
		const parts = [row.name];
		let current: BackupPlanRow | undefined = row;
		const seen = new Set<string>([row.id]);
		while (current?.parentId && current.parentId !== rootId && !seen.has(current.parentId)) {
			seen.add(current.parentId);
			current = byId.get(current.parentId);
			if (!current) break;
			parts.unshift(current.name);
		}
		return parts.join("/");
	};
	const files: BackupPlanEntry<T>[] = [];
	const folders: BackupPlanEntry<T>[] = [];
	let totalBytes = 0;
	const ordered = descendants
		.filter((row) => !hidden.has(row.id))
		.sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
	for (const row of ordered) {
		const path = pathOf(row);
		if (row.kind === "folder") {
			folders.push({ row, path: `${path}/` });
			continue;
		}
		if (row.kind !== "file") {
			skipped.push(`${path} (unsupported item kind)`);
			continue;
		}
		if (row.uploadId) {
			skipped.push(`${path} (upload not finished)`);
			continue;
		}
		files.push({ row, path });
		totalBytes += Math.max(0, row.size);
	}
	if (folders.length > MAX_SHARED_DRIVE_BACKUP_FOLDERS) {
		throw new SharedDriveBackupError(
			"too_many_files",
			`This shared drive has ${folders.length} folders, more than the backup limit of ${MAX_SHARED_DRIVE_BACKUP_FOLDERS} folders. Split the drive or download folders separately.`,
		);
	}
	if (files.length > maxFiles) {
		throw new SharedDriveBackupError(
			"too_many_files",
			`This shared drive has ${files.length} files, more than the backup limit of ${maxFiles} files. Split the drive or download folders separately.`,
		);
	}
	if (totalBytes > maxBytes) {
		throw new SharedDriveBackupError(
			"too_large",
			`This shared drive holds ${totalBytes} bytes, more than the backup limit of ${maxBytes} bytes. Download large folders separately.`,
		);
	}
	return { files, folders, skipped, totalBytes };
}

/**
 * One archive entry path, normalised to a safe relative path, or null when it
 * could escape the target drive (zip-slip): absolute paths, drive letters,
 * backslashes, `..`/`.` segments, NUL and over-deep paths are all refused.
 * A trailing slash marks a folder and is preserved.
 */
export function sanitizeBackupPath(raw: string): string | null {
	if (!raw || raw.length > MAX_BACKUP_PATH_LENGTH || raw.includes("\0") || raw.includes("\\")) return null;
	if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) return null;
	const isFolder = raw.endsWith("/");
	const segments = raw.split("/").filter((segment) => segment.length > 0);
	if (!segments.length || segments.length > MAX_SHARED_DRIVE_BACKUP_DEPTH) return null;
	if (segments.some((segment) => segment === "." || segment === "..")) return null;
	return segments.join("/") + (isFolder ? "/" : "");
}

export type ParsedBackupEntry = { path: string; bytes: Uint8Array };
export type ParsedSharedDriveBackup = {
	files: ParsedBackupEntry[];
	/** Folder paths without the trailing slash, parents first. */
	folders: string[];
	manifest: SharedDriveBackupManifest | null;
	totalBytes: number;
};

type CentralEntry = {
	name: string;
	method: number;
	flags: number;
	crc: number;
	compressedSize: number;
	size: number;
	localOffset: number;
	externalAttrs: number;
};

function centralDirectory(bytes: Uint8Array): CentralEntry[] | null {
	if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tailStart = Math.max(0, bytes.byteLength - 65_557);
	let eocd = -1;
	for (let index = bytes.byteLength - 22; index >= tailStart; index -= 1) {
		if (dv.getUint32(index, true) === 0x06054b50) {
			eocd = index;
			break;
		}
	}
	if (eocd < 0) return null;
	let count = dv.getUint16(eocd + 10, true);
	let size = dv.getUint32(eocd + 12, true);
	let offset = dv.getUint32(eocd + 16, true);
	if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
		const locator = eocd - 20;
		if (locator < 0 || dv.getUint32(locator, true) !== 0x07064b50) return null;
		const record = Number(dv.getBigUint64(locator + 8, true));
		if (record + 56 > bytes.byteLength || dv.getUint32(record, true) !== 0x06064b50) return null;
		count = Number(dv.getBigUint64(record + 32, true));
		size = Number(dv.getBigUint64(record + 40, true));
		offset = Number(dv.getBigUint64(record + 48, true));
	}
	if (!Number.isSafeInteger(count) || count < 0 || offset + size > bytes.byteLength) return null;
	const entries: CentralEntry[] = [];
	let position = offset;
	for (let seen = 0; seen < count; seen += 1) {
		if (position + 46 > offset + size || dv.getUint32(position, true) !== 0x02014b50) return null;
		const nameLength = dv.getUint16(position + 28, true);
		const extraLength = dv.getUint16(position + 30, true);
		const commentLength = dv.getUint16(position + 32, true);
		if (position + 46 + nameLength + extraLength + commentLength > bytes.byteLength) return null;
		let compressedSize = dv.getUint32(position + 20, true);
		let uncompressedSize = dv.getUint32(position + 24, true);
		let localOffset = dv.getUint32(position + 42, true);
		let extra = position + 46 + nameLength;
		const extraEnd = extra + extraLength;
		while (extra + 4 <= extraEnd) {
			const tag = dv.getUint16(extra, true);
			const length = dv.getUint16(extra + 2, true);
			if (tag === 0x0001) {
				let cursor = extra + 4;
				const read64 = () => {
					const value = cursor + 8 <= extraEnd ? Number(dv.getBigUint64(cursor, true)) : Number.NaN;
					cursor += 8;
					return value;
				};
				if (uncompressedSize === 0xffffffff) uncompressedSize = read64();
				if (compressedSize === 0xffffffff) compressedSize = read64();
				if (localOffset === 0xffffffff) localOffset = read64();
			}
			extra += 4 + length;
		}
		let name: string;
		try {
			name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(position + 46, position + 46 + nameLength));
		} catch {
			return null;
		}
		entries.push({
			name,
			method: dv.getUint16(position + 10, true),
			flags: dv.getUint16(position + 8, true),
			crc: dv.getUint32(position + 16, true),
			compressedSize,
			size: uncompressedSize,
			localOffset,
			externalAttrs: dv.getUint32(position + 38, true),
		});
		position += 46 + nameLength + extraLength + commentLength;
	}
	return entries;
}

/**
 * Reads a backup ZIP fully in memory under hard limits. Any unsafe path,
 * duplicate, symlink, encrypted or corrupt entry, or a limit breach rejects
 * the whole archive before anything is written — a restore never half-applies
 * because of a bad entry discovered late.
 */
export function parseSharedDriveBackup(
	bytes: Uint8Array,
	limits: { maxFiles?: number; maxBytes?: number; maxArchiveBytes?: number } = {},
): ParsedSharedDriveBackup {
	const maxFiles = limits.maxFiles ?? MAX_SHARED_DRIVE_BACKUP_FILES;
	const maxBytes = limits.maxBytes ?? MAX_SHARED_DRIVE_BACKUP_BYTES;
	const maxArchiveBytes = limits.maxArchiveBytes ?? MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES;
	if (bytes.byteLength > maxArchiveBytes) {
		throw new SharedDriveBackupError("too_large", `The backup archive is larger than the ${maxArchiveBytes} byte import limit.`);
	}
	const central = centralDirectory(bytes);
	if (!central) {
		throw new SharedDriveBackupError("invalid_archive", "The uploaded file is not a readable ZIP archive.");
	}
	// Folder entries are not file-counted below; cap the entry total up
	// front so a crafted archive cannot force unbounded folder bookkeeping.
	if (central.length > maxFiles + MAX_SHARED_DRIVE_BACKUP_FOLDERS + 2) {
		throw new SharedDriveBackupError("too_many_files", "The backup archive contains too many entries and was rejected.");
	}
	// A backup zipped up again by hand often gains one wrapping folder; when
	// the manifest sits inside it, that folder is packaging, not content.
	const manifestEntry = central.find(
		(entry) => entry.name === SHARED_DRIVE_BACKUP_MANIFEST || entry.name.endsWith(`/${SHARED_DRIVE_BACKUP_MANIFEST}`),
	);
	const prefix = manifestEntry && manifestEntry.name !== SHARED_DRIVE_BACKUP_MANIFEST
		? manifestEntry.name.slice(0, -SHARED_DRIVE_BACKUP_MANIFEST.length)
		: "";
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const files: ParsedBackupEntry[] = [];
	const folderSet = new Set<string>();
	const seenPaths = new Set<string>();
	let manifest: SharedDriveBackupManifest | null = null;
	let totalBytes = 0;
	for (const entry of central) {
		const rawName = prefix && entry.name.startsWith(prefix) ? entry.name.slice(prefix.length) : entry.name;
		if (!rawName) continue;
		const path = sanitizeBackupPath(rawName);
		if (!path) {
			throw new SharedDriveBackupError("unsafe_path", `The archive contains an unsafe path (${entry.name.slice(0, 120)}) and was rejected.`);
		}
		// Unix symlink entries must never be recreated as files pointing outside.
		const unixMode = entry.externalAttrs >>> 16;
		if ((unixMode & 0o170000) === 0o120000) {
			throw new SharedDriveBackupError("unsafe_path", `The archive contains a symbolic link (${path}) and was rejected.`);
		}
		if (path.endsWith("/")) {
			folderSet.add(path.slice(0, -1));
			continue;
		}
		if (seenPaths.has(path.toLowerCase())) {
			throw new SharedDriveBackupError("duplicate_path", `The archive contains ${path} twice and was rejected.`);
		}
		seenPaths.add(path.toLowerCase());
		if (entry.flags & 1) {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} is encrypted and cannot be restored.`);
		}
		if (entry.method !== 0 && entry.method !== 8) {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} uses an unsupported compression method.`);
		}
		if (!Number.isSafeInteger(entry.size) || entry.size < 0 || totalBytes + entry.size > maxBytes) {
			throw new SharedDriveBackupError("too_large", `The backup expands beyond the ${maxBytes} byte import limit.`);
		}
		if (entry.compressedSize > 0 && entry.size > 1024 * 1024 && entry.size / entry.compressedSize > MAX_BACKUP_RATIO) {
			throw new SharedDriveBackupError("too_large", `The archive entry ${path} expands implausibly (possible zip bomb) and was rejected.`);
		}
		const local = entry.localOffset;
		if (local + 30 > bytes.byteLength || dv.getUint32(local, true) !== 0x04034b50) {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} is corrupt.`);
		}
		const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
		if (dataStart + entry.compressedSize > bytes.byteLength) {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} is truncated.`);
		}
		const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
		let content: Uint8Array;
		try {
			content = entry.method === 0
				? compressed.slice()
				: new Uint8Array(inflateRawSync(compressed, { maxOutputLength: Math.max(entry.size, 1) }));
		} catch {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} could not be decompressed.`);
		}
		if (content.byteLength !== entry.size || crc32(content) !== entry.crc) {
			throw new SharedDriveBackupError("invalid_archive", `The archive entry ${path} failed its integrity check.`);
		}
		if (path === SHARED_DRIVE_BACKUP_MANIFEST) {
			try {
				const parsed = JSON.parse(new TextDecoder().decode(content)) as SharedDriveBackupManifest;
				if (
					parsed?.kind === "open-workspace-shared-drive-backup" &&
					typeof parsed.driveName === "string" &&
					typeof parsed.exportedAt === "string"
				) manifest = parsed;
			} catch {
				// A foreign or damaged manifest is informational only.
			}
			continue;
		}
		files.push({ path, bytes: content });
		totalBytes += content.byteLength;
		if (files.length > maxFiles) {
			throw new SharedDriveBackupError("too_many_files", `The backup holds more than the import limit of ${maxFiles} files.`);
		}
		// Parent folders of a file exist even without explicit folder entries.
		const segments = path.split("/");
		for (let depth = 1; depth < segments.length; depth += 1) {
			folderSet.add(segments.slice(0, depth).join("/"));
		}
	}
	const folders = [...folderSet].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
	return { files, folders, manifest, totalBytes };
}
