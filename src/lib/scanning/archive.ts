/**
 * Bounded archive unpacking for the thorough level. Existing dependencies only:
 * ZIP via central directory + node:zlib inflateRaw, TAR by header parsing, GZIP via zlib.
 * Hard limits (depth, entry count, total unpacked bytes, compression ratio) keep zip
 * bombs from turning the scanner into the denial of service.
 */

export type ArchiveEntry = { name: string; bytes: Uint8Array };
export type ArchiveLimits = { maxDepth: number; maxEntries: number; maxTotalBytes: number; maxRatio: number };

export const THOROUGH_ARCHIVE_LIMITS: ArchiveLimits = {
	maxDepth: 3,
	maxEntries: 200,
	maxTotalBytes: 100 * 1024 * 1024,
	maxRatio: 100,
};

export type UnpackResult = { entries: ArchiveEntry[]; truncated: boolean; note?: string };

async function inflateRaw(data: Uint8Array, maxOutputLength = THOROUGH_ARCHIVE_LIMITS.maxTotalBytes): Promise<Uint8Array | null> {
	const zlib = await import("node:zlib").catch(() => null);
	if (!zlib) return null;
	return await new Promise((resolve) => {
		zlib.inflateRaw(Buffer.from(data), { maxOutputLength }, (error, out) => {
			resolve(error ? null : new Uint8Array(out));
		});
	});
}

async function gunzip(data: Uint8Array): Promise<Uint8Array | null> {
	const zlib = await import("node:zlib").catch(() => null);
	if (!zlib) return null;
	return await new Promise((resolve) => {
		zlib.gunzip(Buffer.from(data), { maxOutputLength: THOROUGH_ARCHIVE_LIMITS.maxTotalBytes }, (error, out) => {
			resolve(error ? null : new Uint8Array(out));
		});
	});
}

/** Streaming gunzip that stops as soon as the output passes the cap, so a gzip bomb never fully materialises. */
async function gunzipBounded(data: Uint8Array, maxBytes: number): Promise<{ bytes: Uint8Array } | { error: "too_large" | "corrupt" }> {
	const zlib = await import("node:zlib").catch(() => null);
	if (!zlib) return { error: "corrupt" };
	return await new Promise((resolve) => {
		const stream = zlib.createGunzip();
		const chunks: Buffer[] = [];
		let total = 0;
		let settled = false;
		const finish = (result: { bytes: Uint8Array } | { error: "too_large" | "corrupt" }) => {
			if (settled) return;
			settled = true;
			stream.destroy();
			resolve(result);
		};
		stream.on("data", (chunk: Buffer) => {
			total += chunk.byteLength;
			if (total > maxBytes) { finish({ error: "too_large" }); return; }
			chunks.push(chunk);
		});
		stream.on("error", () => finish({ error: "corrupt" }));
		stream.on("end", () => finish({ bytes: new Uint8Array(Buffer.concat(chunks, total)) }));
		stream.end(Buffer.from(data));
	});
}

type ZipMember = { name: string; method: number; compressedSize: number; size: number; localOffset: number; encrypted: boolean; modifiedAt: string | null };

/** ZIP stores a DOS date/time pair (2-second resolution, no timezone); rendered as-is in UTC. */
function dosDateTime(time: number, date: number): string | null {
	if (!date) return null;
	const year = 1980 + (date >> 9);
	const month = (date >> 5) & 0x0f;
	const day = date & 0x1f;
	const hour = time >> 11;
	const minute = (time >> 5) & 0x3f;
	const second = (time & 0x1f) * 2;
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
	const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
	return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function decodeEntryName(bytes: Uint8Array): string {
	try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
	catch { return new TextDecoder("latin1").decode(bytes); }
}

function zipMembers(bytes: Uint8Array): ZipMember[] | null {
	const tail = bytes.subarray(Math.max(0, bytes.byteLength - 65_557));
	const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
	let eocd = -1;
	for (let index = tail.byteLength - 22; index >= 0; index -= 1) {
		if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break; }
	}
	if (eocd < 0) return null;
	let count = view.getUint16(eocd + 10, true);
	let size = view.getUint32(eocd + 12, true);
	let offset = view.getUint32(eocd + 16, true);
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// ZIP64: saturated EOCD fields point at a locator + 64-bit end record before the classic EOCD.
	if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
		const tailStart = bytes.byteLength - tail.byteLength;
		const locator = tailStart + eocd - 20;
		if (locator < 0 || dv.getUint32(locator, true) !== 0x07064b50) return null;
		const record = Number(dv.getBigUint64(locator + 8, true));
		if (record + 56 > bytes.byteLength || dv.getUint32(record, true) !== 0x06064b50) return null;
		count = Number(dv.getBigUint64(record + 32, true));
		size = Number(dv.getBigUint64(record + 40, true));
		offset = Number(dv.getBigUint64(record + 48, true));
	}
	if (!Number.isSafeInteger(count) || offset + size > bytes.byteLength) return null;
	const members: ZipMember[] = [];
	let position = offset;
	for (let seen = 0; seen < count && position + 46 <= offset + size; seen += 1) {
		if (dv.getUint32(position, true) !== 0x02014b50) break;
		const flags = dv.getUint16(position + 8, true);
		const method = dv.getUint16(position + 10, true);
		let compressedSize = dv.getUint32(position + 20, true);
		let uncompressedSize = dv.getUint32(position + 24, true);
		const nameLength = dv.getUint16(position + 28, true);
		const extraLength = dv.getUint16(position + 30, true);
		const commentLength = dv.getUint16(position + 32, true);
		let localOffset = dv.getUint32(position + 42, true);
		if (position + 46 + nameLength + extraLength > bytes.byteLength) break;
		// ZIP64 extra field (0x0001) carries the real values for saturated 32-bit fields, in a fixed order.
		let extra = position + 46 + nameLength;
		const extraEnd = extra + extraLength;
		while (extra + 4 <= extraEnd) {
			const tag = dv.getUint16(extra, true);
			const length = dv.getUint16(extra + 2, true);
			if (tag === 0x0001) {
				let cursor = extra + 4;
				const read64 = () => { const value = cursor + 8 <= extraEnd ? Number(dv.getBigUint64(cursor, true)) : Number.NaN; cursor += 8; return value; };
				if (uncompressedSize === 0xffffffff) uncompressedSize = read64();
				if (compressedSize === 0xffffffff) compressedSize = read64();
				if (localOffset === 0xffffffff) localOffset = read64();
			}
			extra += 4 + length;
		}
		const name = decodeEntryName(bytes.subarray(position + 46, position + 46 + nameLength));
		members.push({
			name, method, compressedSize, size: uncompressedSize, localOffset,
			encrypted: (flags & 1) !== 0,
			modifiedAt: dosDateTime(dv.getUint16(position + 12, true), dv.getUint16(position + 14, true)),
		});
		position += 46 + nameLength + extraLength + commentLength;
	}
	return members;
}

async function unpackZip(bytes: Uint8Array, limits: ArchiveLimits, budget: { entries: number; total: number }): Promise<UnpackResult> {
	const members = zipMembers(bytes);
	if (!members) return { entries: [], truncated: false, note: "Archive directory could not be read." };
	const entries: ArchiveEntry[] = [];
	let truncated = false;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (const member of members) {
		if (member.name.endsWith("/")) continue;
		if (budget.entries >= limits.maxEntries || budget.total + member.size > limits.maxTotalBytes) { truncated = true; break; }
		if (member.compressedSize > 0 && member.size / member.compressedSize > limits.maxRatio && member.size > 1024 * 1024) {
			return { entries, truncated: true, note: `Entry ${member.name} has an extreme compression ratio (possible zip bomb); unpacking stopped.` };
		}
		if (member.encrypted) { truncated = true; continue; }
		// Local header: 30 bytes + name + extra, then the compressed data.
		const local = member.localOffset;
		if (local + 30 > bytes.byteLength || dv.getUint32(local, true) !== 0x04034b50) { truncated = true; continue; }
		const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
		const compressed = bytes.subarray(dataStart, Math.min(dataStart + member.compressedSize, bytes.byteLength));
		let content: Uint8Array | null = null;
		if (member.method === 0) content = compressed.slice();
		else if (member.method === 8) content = await inflateRaw(compressed);
		if (!content) { truncated = true; continue; }
		budget.entries += 1;
		budget.total += content.byteLength;
		entries.push({ name: member.name, bytes: content });
	}
	return { entries, truncated };
}

function unpackTar(bytes: Uint8Array, limits: ArchiveLimits, budget: { entries: number; total: number }): UnpackResult {
	const entries: ArchiveEntry[] = [];
	let truncated = false;
	let position = 0;
	const text = (start: number, length: number) => new TextDecoder().decode(bytes.subarray(start, start + length)).replace(/\0.*$/, "").trim();
	while (position + 512 <= bytes.byteLength) {
		const name = text(position, 100);
		if (!name) break;
		const size = Number.parseInt(text(position + 124, 12) || "0", 8) || 0;
		const type = String.fromCharCode(bytes[position + 156]);
		const dataStart = position + 512;
		if ((type === "0" || type === "\0") && size > 0) {
			if (budget.entries >= limits.maxEntries || budget.total + size > limits.maxTotalBytes) { truncated = true; break; }
			budget.entries += 1;
			budget.total += size;
			entries.push({ name, bytes: bytes.slice(dataStart, Math.min(dataStart + size, bytes.byteLength)) });
		}
		position = dataStart + Math.ceil(size / 512) * 512;
	}
	return { entries, truncated };
}

function looksLikeTar(bytes: Uint8Array): boolean {
	return bytes.byteLength > 512 && new TextDecoder("latin1").decode(bytes.subarray(257, 262)) === "ustar";
}

/**
 * Unpacks one archive level. The caller recurses with depth-1 for nested archives,
 * sharing the same budget object so limits hold across the whole tree.
 */
export async function unpackArchive(
	filename: string,
	bytes: Uint8Array,
	limits: ArchiveLimits = THOROUGH_ARCHIVE_LIMITS,
	budget: { entries: number; total: number } = { entries: 0, total: 0 },
): Promise<UnpackResult | null> {
	const lower = filename.toLowerCase();
	const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
	const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
	if (isZip) return unpackZip(bytes, limits, budget);
	if (isGzip) {
		if (bytes.byteLength > 0 && limits.maxTotalBytes / bytes.byteLength < 1) return { entries: [], truncated: true };
		const inner = await gunzip(bytes);
		if (!inner) return { entries: [], truncated: true, note: "GZIP content could not be unpacked within limits." };
		if (looksLikeTar(inner) || lower.endsWith(".tgz") || lower.endsWith(".tar.gz")) return unpackTar(inner, limits, budget);
		if (budget.entries >= limits.maxEntries || budget.total + inner.byteLength > limits.maxTotalBytes) return { entries: [], truncated: true };
		budget.entries += 1;
		budget.total += inner.byteLength;
		return { entries: [{ name: filename.replace(/\.gz$/i, "") || "unpacked", bytes: inner }], truncated: false };
	}
	if (looksLikeTar(bytes)) return unpackTar(bytes, limits, budget);
	return null;
}

export function isArchiveName(filename: string): boolean {
	return /\.(zip|tar|tgz|tar\.gz|gz|docx|xlsx|pptx|odt|ods|odp|jar)$/i.test(filename);
}

/**
 * Archive preview (Drive): listing reads only headers — ZIP central directory, TAR header
 * blocks, TAR.GZ via a bounded gunzip — and never extracts to disk. Extracting one entry
 * for download is capped by size and compression ratio (zip-bomb guard) and the caller
 * scans the bytes before serving them. 7z/RAR have no decoder among existing
 * dependencies, so they report a clear unsupported error instead of guessing.
 */
export const ARCHIVE_PREVIEW_LIMITS = {
	/** Largest archive (stored bytes) the preview will open at all. */
	maxArchiveBytes: 100 * 1024 * 1024,
	/** Entries returned to the client; the rest only counts towards `truncated`. */
	maxEntries: 1_000,
	/** Headers scanned while counting / locating one entry. */
	maxScannedEntries: 10_000,
	/** Largest single entry that may be downloaded from inside an archive. */
	maxEntryDownloadBytes: 50 * 1024 * 1024,
	/** Cap on the gunzipped TAR stream behind a .tar.gz / .gz. */
	maxDecompressedBytes: 256 * 1024 * 1024,
	/** Uncompressed/compressed ratio above which an entry is treated as a possible zip bomb. */
	maxRatio: 100,
} as const;

export type ArchivePreviewFormat = "zip" | "tar" | "tar.gz" | "gz";
export type ArchivePreviewError =
	| "unsupported_format" | "unsupported_7z" | "unsupported_rar" | "corrupt" | "too_large"
	| "entry_not_found" | "entry_too_large" | "entry_encrypted" | "entry_unsupported_method" | "zip_bomb_suspect";

export type ArchivePreviewEntry = {
	/** Position in the archive; pass back to extractArchiveEntry. */
	index: number;
	name: string;
	size: number;
	compressedSize: number | null;
	modifiedAt: string | null;
	isDirectory: boolean;
	encrypted: boolean;
	downloadable: boolean;
};

export type ArchiveListing =
	| { ok: true; format: ArchivePreviewFormat; entries: ArchivePreviewEntry[]; truncated: boolean; totalEntries: number; totalSize: number }
	| { ok: false; error: ArchivePreviewError };

export type ArchiveExtraction =
	| { ok: true; name: string; bytes: Uint8Array }
	| { ok: false; error: ArchivePreviewError };

function cleanEntryName(name: string): string {
	// eslint-disable-next-line no-control-regex
	return name.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 1024);
}

function detectPreviewFormat(filename: string, bytes: Uint8Array): ArchivePreviewFormat | ArchivePreviewError {
	if (bytes.byteLength >= 6 && bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c) return "unsupported_7z";
	if (bytes.byteLength >= 4 && bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) return "unsupported_rar";
	if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "zip";
	if (bytes[0] === 0x1f && bytes[1] === 0x8b) return /\.(tar\.gz|tgz)$/i.test(filename) ? "tar.gz" : "gz";
	if (looksLikeTar(bytes)) return "tar";
	if (/\.7z$/i.test(filename)) return "unsupported_7z";
	if (/\.rar$/i.test(filename)) return "unsupported_rar";
	return "unsupported_format";
}

function zipListing(members: ZipMember[]): ArchiveListing {
	const entries: ArchivePreviewEntry[] = [];
	let totalSize = 0;
	for (const [index, member] of members.entries()) {
		const isDirectory = member.name.endsWith("/");
		if (!isDirectory && Number.isFinite(member.size)) totalSize += member.size;
		if (entries.length >= ARCHIVE_PREVIEW_LIMITS.maxEntries) continue;
		entries.push({
			index,
			name: cleanEntryName(member.name),
			size: Number.isFinite(member.size) ? member.size : 0,
			compressedSize: Number.isFinite(member.compressedSize) ? member.compressedSize : null,
			modifiedAt: member.modifiedAt,
			isDirectory,
			encrypted: member.encrypted,
			downloadable: !isDirectory && !member.encrypted && (member.method === 0 || member.method === 8)
				&& member.size <= ARCHIVE_PREVIEW_LIMITS.maxEntryDownloadBytes,
		});
	}
	return {
		ok: true, format: "zip", entries,
		truncated: members.length > entries.length,
		totalEntries: members.length, totalSize,
	};
}

type TarMember = { name: string; size: number; modifiedAt: string | null; isDirectory: boolean; isFile: boolean; dataStart: number };

/** TAR numeric field: octal text, or base-256 binary when the high bit of the first byte is set. */
function tarNumber(bytes: Uint8Array, start: number, length: number): number {
	if (bytes[start] & 0x80) {
		let value = bytes[start] & 0x7f;
		for (let index = start + 1; index < start + length; index += 1) value = value * 256 + bytes[index];
		return value;
	}
	const text = new TextDecoder("latin1").decode(bytes.subarray(start, start + length)).replace(/\0.*$/, "").trim();
	return text ? Number.parseInt(text, 8) : 0;
}

/** Walks TAR headers only; entry data is skipped by offset, never copied (except a longname/pax header). */
function tarMembers(bytes: Uint8Array): TarMember[] | null {
	const members: TarMember[] = [];
	const text = (start: number, length: number) => decodeEntryName(bytes.subarray(start, start + length)).replace(/\0.*$/, "");
	let position = 0;
	let longName: string | null = null;
	let pax: { path?: string; size?: number; mtime?: number } | null = null;
	while (position + 512 <= bytes.byteLength && members.length < ARCHIVE_PREVIEW_LIMITS.maxScannedEntries) {
		const rawName = text(position, 100);
		if (!rawName) break;
		const headerSize = tarNumber(bytes, position + 124, 12);
		if (!Number.isFinite(headerSize) || headerSize < 0) return null;
		const type = String.fromCharCode(bytes[position + 156]);
		const dataStart = position + 512;
		const dataEnd = dataStart + Math.ceil(headerSize / 512) * 512;
		// A header may declare more data than the archive holds (truncated file, or a
		// lying size): the entry still lists — extraction bounds-checks before reading —
		// and the walk simply ends there instead of failing the whole listing.
		if (type === "L") {
			longName = text(dataStart, Math.min(headerSize, 4096));
		} else if (type === "x") {
			pax = {};
			const body = new TextDecoder().decode(bytes.subarray(dataStart, dataStart + Math.min(headerSize, 65_536)));
			for (const match of body.matchAll(/\d+ ([a-z]+)=([^\n]*)\n/g)) {
				if (match[1] === "path") pax.path = match[2];
				else if (match[1] === "size") pax.size = Number(match[2]);
				else if (match[1] === "mtime") pax.mtime = Number(match[2]);
			}
		} else if (type !== "g" && type !== "K") {
			const prefix = text(position + 345, 155);
			const name = pax?.path ?? longName ?? (prefix ? `${prefix}/${rawName}` : rawName);
			const size = pax?.size ?? headerSize;
			const mtime = pax?.mtime ?? tarNumber(bytes, position + 136, 12);
			const isDirectory = type === "5" || name.endsWith("/");
			members.push({
				name, size, dataStart, isDirectory,
				isFile: type === "0" || type === "\0" || type === "7",
				modifiedAt: mtime > 0 && Number.isFinite(mtime) ? new Date(mtime * 1000).toISOString() : null,
			});
			longName = null;
			pax = null;
		}
		position = dataEnd;
	}
	return members;
}

function tarListing(format: ArchivePreviewFormat, members: TarMember[]): ArchiveListing {
	const entries = members.slice(0, ARCHIVE_PREVIEW_LIMITS.maxEntries).map((member, index) => ({
		index,
		name: cleanEntryName(member.name),
		size: member.isDirectory ? 0 : member.size,
		compressedSize: null,
		modifiedAt: member.modifiedAt,
		isDirectory: member.isDirectory,
		encrypted: false,
		downloadable: member.isFile && !member.isDirectory && member.size <= ARCHIVE_PREVIEW_LIMITS.maxEntryDownloadBytes,
	}));
	return {
		ok: true, format, entries,
		truncated: members.length > entries.length,
		totalEntries: members.length,
		totalSize: members.reduce((sum, member) => sum + (member.isDirectory ? 0 : member.size), 0),
	};
}

/** Original filename stored in a gzip header (FNAME), when present. */
function gzipInnerName(bytes: Uint8Array): string | null {
	if (bytes.byteLength < 10 || !(bytes[3] & 0x08)) return null;
	let position = 10;
	if (bytes[3] & 0x04) position += 2 + (bytes[position] | (bytes[position + 1] << 8));
	const start = position;
	while (position < bytes.byteLength && bytes[position] !== 0) position += 1;
	return position > start ? decodeEntryName(bytes.subarray(start, position)) : null;
}

async function previewMembers(filename: string, bytes: Uint8Array): Promise<
	| { format: "zip"; members: ZipMember[] }
	| { format: "tar" | "tar.gz"; members: TarMember[]; tarBytes: Uint8Array }
	| { format: "gz"; innerName: string; inner: Uint8Array }
	| { error: ArchivePreviewError }
> {
	if (bytes.byteLength > ARCHIVE_PREVIEW_LIMITS.maxArchiveBytes) return { error: "too_large" };
	const format = detectPreviewFormat(filename, bytes);
	if (format !== "zip" && format !== "tar" && format !== "tar.gz" && format !== "gz") return { error: format };
	if (format === "zip") {
		const members = zipMembers(bytes);
		return members ? { format, members } : { error: "corrupt" };
	}
	if (format === "tar") {
		const members = tarMembers(bytes);
		return members ? { format, members, tarBytes: bytes } : { error: "corrupt" };
	}
	const inner = await gunzipBounded(bytes, ARCHIVE_PREVIEW_LIMITS.maxDecompressedBytes);
	if ("error" in inner) return { error: inner.error };
	// A .gz whose content is a TAR lists as tar.gz even without the double extension.
	if (format === "tar.gz" || looksLikeTar(inner.bytes)) {
		const members = tarMembers(inner.bytes);
		return members ? { format: "tar.gz", members, tarBytes: inner.bytes } : { error: "corrupt" };
	}
	return { format: "gz", innerName: gzipInnerName(bytes) ?? (filename.replace(/\.gz$/i, "") || "unpacked"), inner: inner.bytes };
}

export async function listArchive(filename: string, bytes: Uint8Array): Promise<ArchiveListing> {
	const preview = await previewMembers(filename, bytes);
	if ("error" in preview) return { ok: false, error: preview.error };
	if (preview.format === "zip") return zipListing(preview.members);
	if (preview.format === "gz") {
		return {
			ok: true, format: "gz", truncated: false, totalEntries: 1, totalSize: preview.inner.byteLength,
			entries: [{
				index: 0, name: cleanEntryName(preview.innerName), size: preview.inner.byteLength, compressedSize: bytes.byteLength,
				modifiedAt: null, isDirectory: false, encrypted: false,
				downloadable: preview.inner.byteLength <= ARCHIVE_PREVIEW_LIMITS.maxEntryDownloadBytes,
			}],
		};
	}
	return tarListing(preview.format, preview.members);
}

/**
 * Extracts exactly one entry (by listing index) into memory for download. Declared size,
 * compression ratio and the actual inflated length are all checked against the caps, so a
 * lying header cannot expand past them. Nothing is written to disk.
 */
export async function extractArchiveEntry(filename: string, bytes: Uint8Array, index: number): Promise<ArchiveExtraction> {
	if (!Number.isInteger(index) || index < 0 || index >= ARCHIVE_PREVIEW_LIMITS.maxScannedEntries) return { ok: false, error: "entry_not_found" };
	const preview = await previewMembers(filename, bytes);
	if ("error" in preview) return { ok: false, error: preview.error };
	const max = ARCHIVE_PREVIEW_LIMITS.maxEntryDownloadBytes;
	if (preview.format === "gz") {
		if (index !== 0) return { ok: false, error: "entry_not_found" };
		if (preview.inner.byteLength > max) return { ok: false, error: "entry_too_large" };
		return { ok: true, name: cleanEntryName(preview.innerName), bytes: preview.inner };
	}
	if (preview.format === "tar" || preview.format === "tar.gz") {
		const member = preview.members[index];
		if (!member || !member.isFile || member.isDirectory) return { ok: false, error: "entry_not_found" };
		if (member.size > max) return { ok: false, error: "entry_too_large" };
		if (member.dataStart + member.size > preview.tarBytes.byteLength) return { ok: false, error: "corrupt" };
		return { ok: true, name: cleanEntryName(member.name), bytes: preview.tarBytes.slice(member.dataStart, member.dataStart + member.size) };
	}
	if (preview.format !== "zip") return { ok: false, error: "corrupt" };
	const member = preview.members[index];
	if (!member || member.name.endsWith("/")) return { ok: false, error: "entry_not_found" };
	if (member.encrypted) return { ok: false, error: "entry_encrypted" };
	if (member.method !== 0 && member.method !== 8) return { ok: false, error: "entry_unsupported_method" };
	if (!Number.isFinite(member.size) || member.size > max) return { ok: false, error: "entry_too_large" };
	if (member.compressedSize > 0 && member.size / member.compressedSize > ARCHIVE_PREVIEW_LIMITS.maxRatio && member.size > 1024 * 1024) {
		return { ok: false, error: "zip_bomb_suspect" };
	}
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const local = member.localOffset;
	if (local + 30 > bytes.byteLength || dv.getUint32(local, true) !== 0x04034b50) return { ok: false, error: "corrupt" };
	const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
	if (dataStart + member.compressedSize > bytes.byteLength) return { ok: false, error: "corrupt" };
	const compressed = bytes.subarray(dataStart, dataStart + member.compressedSize);
	const content = member.method === 0 ? compressed.slice() : await inflateRaw(compressed, max);
	if (!content) return { ok: false, error: member.size >= max ? "entry_too_large" : "corrupt" };
	if (content.byteLength > max) return { ok: false, error: "entry_too_large" };
	return { ok: true, name: cleanEntryName(member.name), bytes: content };
}
