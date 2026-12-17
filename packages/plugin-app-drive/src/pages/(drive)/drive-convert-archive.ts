/**
 * Archive conversion primitives (ZIP / TAR / gzip), implemented from the
 * format specifications on top of CompressionStream — no third-party code.
 *
 * Safety model: entries are only ever held in memory and re-packed into
 * another archive or listed, never written to a filesystem. Even so, entry
 * names are validated on read (no absolute paths, no `..` segments, no
 * drive letters or NULs) so a crafted archive cannot smuggle a traversal
 * path into a later extraction, and hard caps on entry count and total
 * uncompressed size stop zip/tar bombs before they exhaust the tab.
 */

export type ArchiveEntry = {
	/** Normalized relative path with `/` separators; directories end with `/`. */
	name: string;
	data: Uint8Array;
	directory: boolean;
	/** Seconds since epoch, when the source archive recorded one. */
	mtime?: number;
};

export const MAX_ARCHIVE_ENTRIES = 5000;
export const MAX_ARCHIVE_TOTAL_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRY_BYTES = 256 * 1024 * 1024;
/** Compressed input cap; anything larger is refused before parsing. */
export const MAX_ARCHIVE_INPUT_BYTES = 512 * 1024 * 1024;

export function assertArchiveInputSize(size: number): void {
	if (size > MAX_ARCHIVE_INPUT_BYTES) {
		throw new Error(`Archive is too large to convert in the browser (limit ${Math.round(MAX_ARCHIVE_INPUT_BYTES / 1024 / 1024)} MB)`);
	}
}

function assertEntryBudget(entries: ArchiveEntry[], nextBytes: number): void {
	if (entries.length >= MAX_ARCHIVE_ENTRIES) throw new Error(`Archive has too many files (limit ${MAX_ARCHIVE_ENTRIES})`);
	if (nextBytes > MAX_ARCHIVE_ENTRY_BYTES) throw new Error("Archive contains a file that is too large to convert in the browser");
	const total = entries.reduce((sum, entry) => sum + entry.data.length, 0) + nextBytes;
	if (total > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("Archive expands to more than the browser conversion limit (256 MB)");
}

/**
 * Validates and normalizes an archive entry name. Returns null for anything
 * that could escape a destination folder: absolute paths, `..` segments,
 * Windows drive/UNC paths, NUL bytes and empty names.
 */
export function sanitizeArchivePath(raw: string): string | null {
	if (!raw || raw.includes("\0")) return null;
	const name = raw.replace(/\\/g, "/");
	if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) return null;
	const directory = name.endsWith("/");
	const parts: string[] = [];
	for (const part of name.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") return null;
		parts.push(part);
	}
	if (parts.length === 0) return null;
	return parts.join("/") + (directory ? "/" : "");
}

/** The "./" root entry GNU tar emits for `tar -cf x.tar .` — skipped, not an attack. */
function isArchiveRootEntry(raw: string): boolean {
	return raw === "." || raw === "./" || raw === ".\\";
}

function requireSafePath(raw: string): string {
	const safe = sanitizeArchivePath(raw);
	if (!safe) throw new Error(`Archive contains an unsafe path and was refused: ${raw.slice(0, 120)}`);
	return safe;
}

/* ------------------------------------------------------------ compression -- */

type StreamFormat = "gzip" | "deflate" | "deflate-raw";

async function pipeThrough(bytes: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>, maxOut: number): Promise<Uint8Array> {
	const writer = stream.writable.getWriter();
	const reader = stream.readable.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reading = (async () => {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.length;
			if (total > maxOut) throw new Error("Data exceeds the browser conversion limit (256 MB)");
			chunks.push(value);
		}
	})();
	// Feed in slices so a single huge write cannot deadlock against the reader.
	const writing = (async () => {
		const SLICE = 1024 * 1024;
		for (let offset = 0; offset < bytes.length; offset += SLICE) {
			await writer.write(bytes.subarray(offset, Math.min(bytes.length, offset + SLICE)));
		}
		await writer.close();
	})();
	try {
		await Promise.all([reading, writing]);
	} catch (error) {
		await reader.cancel().catch(() => undefined);
		await writer.abort().catch(() => undefined);
		throw error;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
	return out;
}

export async function compressBytes(bytes: Uint8Array, format: StreamFormat): Promise<Uint8Array> {
	if (typeof CompressionStream === "undefined") throw new Error("CompressionStream is not available in this browser");
	return pipeThrough(bytes, new CompressionStream(format) as TransformStream<Uint8Array, Uint8Array>, MAX_ARCHIVE_TOTAL_BYTES + 1024 * 1024);
}

export async function decompressBytes(bytes: Uint8Array, format: StreamFormat, maxOut = MAX_ARCHIVE_TOTAL_BYTES): Promise<Uint8Array> {
	if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream is not available in this browser");
	try {
		return await pipeThrough(bytes, new DecompressionStream(format) as TransformStream<Uint8Array, Uint8Array>, maxOut);
	} catch (error) {
		if (error instanceof Error && error.message.includes("limit")) throw error;
		throw new Error("Compressed data is corrupt or uses an unsupported method");
	}
}

export const gzipBytes = (bytes: Uint8Array) => compressBytes(bytes, "gzip");
export const gunzipBytes = (bytes: Uint8Array, maxOut?: number) => decompressBytes(bytes, "gzip", maxOut);

/* ------------------------------------------------------------------- crc -- */

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

export function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------- zip -- */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function dosDateTime(mtimeSeconds?: number): { time: number; date: number } {
	const date = mtimeSeconds ? new Date(mtimeSeconds * 1000) : new Date();
	const year = Math.min(2107, Math.max(1980, date.getFullYear()));
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

function fromDosDateTime(time: number, date: number): number {
	const parsed = new Date(
		((date >> 9) & 0x7f) + 1980, ((date >> 5) & 0x0f) - 1, date & 0x1f,
		(time >> 11) & 0x1f, (time >> 5) & 0x3f, (time & 0x1f) * 2,
	);
	return Math.floor(parsed.getTime() / 1000);
}

/** Writes a ZIP archive; each entry is deflated when that actually shrinks it, stored otherwise. */
export async function writeZip(entries: ArchiveEntry[]): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = requireSafePath(entry.name);
		const nameBytes = textEncoder.encode(name);
		const data = entry.directory ? new Uint8Array(0) : entry.data;
		let method = 0;
		let payload = data;
		if (!entry.directory && data.length > 64) {
			const deflated = await compressBytes(data, "deflate-raw");
			if (deflated.length < data.length) { method = 8; payload = deflated; }
		}
		const crc = crc32(data);
		const { time, date } = dosDateTime(entry.mtime);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true); // version needed
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, method, true);
		local.setUint16(10, time, true);
		local.setUint16(12, date, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, payload.length, true);
		local.setUint32(22, data.length, true);
		local.setUint16(26, nameBytes.length, true);
		parts.push(new Uint8Array(local.buffer), nameBytes, payload);

		const header = new DataView(new ArrayBuffer(46));
		header.setUint32(0, 0x02014b50, true);
		header.setUint16(4, 0x0314, true); // made by: Unix, version 20
		header.setUint16(6, 20, true);
		header.setUint16(8, 0x0800, true);
		header.setUint16(10, method, true);
		header.setUint16(12, time, true);
		header.setUint16(14, date, true);
		header.setUint32(16, crc, true);
		header.setUint32(20, payload.length, true);
		header.setUint32(24, data.length, true);
		header.setUint16(28, nameBytes.length, true);
		// External attributes: regular file 0644 / directory 0755 (Unix mode in the high half).
		header.setUint32(38, ((entry.directory ? 0o40755 : 0o100644) << 16) >>> 0, true);
		header.setUint32(42, offset, true);
		central.push(new Uint8Array(header.buffer), nameBytes);
		offset += 30 + nameBytes.length + payload.length;
	}
	const centralSize = central.reduce((sum, part) => sum + part.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, entries.length, true);
	end.setUint16(10, entries.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	const out = new Uint8Array(offset + centralSize + 22);
	let cursor = 0;
	for (const part of [...parts, ...central, new Uint8Array(end.buffer)]) { out.set(part, cursor); cursor += part.length; }
	return out;
}

function zip64Extra(extra: Uint8Array, needs: { size: boolean; compressed: boolean; offset: boolean }): { size?: number; compressed?: number; offset?: number } {
	const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
	let cursor = 0;
	while (cursor + 4 <= extra.length) {
		const id = view.getUint16(cursor, true);
		const length = view.getUint16(cursor + 2, true);
		if (id === 0x0001) {
			let at = cursor + 4;
			const read64 = () => { const value = Number(view.getBigUint64(at, true)); at += 8; return value; };
			return {
				size: needs.size ? read64() : undefined,
				compressed: needs.compressed ? read64() : undefined,
				offset: needs.offset ? read64() : undefined,
			};
		}
		cursor += 4 + length;
	}
	return {};
}

/** Reads a ZIP archive (store + deflate, incl. ZIP64 sizes). Encrypted or exotic-method entries are refused. */
export async function readZip(bytes: Uint8Array): Promise<ArchiveEntry[]> {
	assertArchiveInputSize(bytes.length);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// Locate the End Of Central Directory record (comment can be up to 64 KiB).
	let eocd = -1;
	const floor = Math.max(0, bytes.length - 22 - 0xffff);
	for (let i = bytes.length - 22; i >= floor; i -= 1) {
		if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { eocd = i; break; }
	}
	if (eocd === -1) throw new Error("Not a ZIP archive (end of central directory not found)");
	let count = view.getUint16(eocd + 10, true);
	let centralOffset = view.getUint32(eocd + 16, true);
	if (count === 0xffff || centralOffset === 0xffffffff) {
		// ZIP64 EOCD locator sits directly before the classic record.
		const locator = eocd - 20;
		if (locator < 0 || view.getUint32(locator, true) !== 0x07064b50) throw new Error("Corrupt ZIP64 archive");
		const record = Number(view.getBigUint64(locator + 8, true));
		if (record + 56 > bytes.length || view.getUint32(record, true) !== 0x06064b50) throw new Error("Corrupt ZIP64 archive");
		count = Number(view.getBigUint64(record + 32, true));
		centralOffset = Number(view.getBigUint64(record + 48, true));
	}
	if (count > MAX_ARCHIVE_ENTRIES) throw new Error(`Archive has too many files (limit ${MAX_ARCHIVE_ENTRIES})`);

	const entries: ArchiveEntry[] = [];
	let cursor = centralOffset;
	for (let index = 0; index < count; index += 1) {
		if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) throw new Error("Corrupt ZIP central directory");
		const flags = view.getUint16(cursor + 8, true);
		const method = view.getUint16(cursor + 10, true);
		const time = view.getUint16(cursor + 12, true);
		const date = view.getUint16(cursor + 14, true);
		const crc = view.getUint32(cursor + 16, true);
		let compressed = view.getUint32(cursor + 20, true);
		let size = view.getUint32(cursor + 24, true);
		const nameLength = view.getUint16(cursor + 28, true);
		const extraLength = view.getUint16(cursor + 30, true);
		const commentLength = view.getUint16(cursor + 32, true);
		let localOffset = view.getUint32(cursor + 42, true);
		const nameStart = cursor + 46;
		if (nameStart + nameLength + extraLength + commentLength > bytes.length) throw new Error("Corrupt ZIP central directory");
		const rawName = textDecoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
		const extra = bytes.subarray(nameStart + nameLength, nameStart + nameLength + extraLength);
		const zip64 = zip64Extra(extra, { size: size === 0xffffffff, compressed: compressed === 0xffffffff, offset: localOffset === 0xffffffff });
		size = zip64.size ?? size;
		compressed = zip64.compressed ?? compressed;
		localOffset = zip64.offset ?? localOffset;
		cursor = nameStart + nameLength + extraLength + commentLength;

		const directory = rawName.endsWith("/") || rawName.endsWith("\\");
		if (isArchiveRootEntry(rawName)) continue;
		const name = requireSafePath(rawName);
		if (flags & 0x0001) throw new Error("Password-protected ZIP entries cannot be converted");
		assertEntryBudget(entries, directory ? 0 : size);
		if (directory) { entries.push({ name, data: new Uint8Array(0), directory: true, mtime: fromDosDateTime(time, date) }); continue; }
		if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("Corrupt ZIP local header");
		const localNameLength = view.getUint16(localOffset + 26, true);
		const localExtraLength = view.getUint16(localOffset + 28, true);
		const dataStart = localOffset + 30 + localNameLength + localExtraLength;
		if (dataStart + compressed > bytes.length) throw new Error("Corrupt ZIP archive (entry overruns the file)");
		const payload = bytes.subarray(dataStart, dataStart + compressed);
		let data: Uint8Array;
		if (method === 0) data = payload.slice();
		else if (method === 8) data = await decompressBytes(payload, "deflate-raw", Math.min(size, MAX_ARCHIVE_ENTRY_BYTES));
		else throw new Error(`ZIP entry "${name}" uses compression method ${method}, which is not supported (only store/deflate)`);
		if (data.length !== size) throw new Error(`ZIP entry "${name}" is corrupt (size mismatch)`);
		if (crc32(data) !== crc) throw new Error(`ZIP entry "${name}" is corrupt (CRC mismatch)`);
		entries.push({ name, data, directory: false, mtime: fromDosDateTime(time, date) });
	}
	return entries;
}

/* ------------------------------------------------------------------- tar -- */

const TAR_BLOCK = 512;

function tarOctal(field: Uint8Array): number {
	// GNU base-256 encoding sets the high bit of the first byte.
	if (field[0]! & 0x80) {
		let value = field[0]! & 0x7f;
		for (let i = 1; i < field.length; i += 1) value = value * 256 + field[i]!;
		return value;
	}
	const text = textDecoder.decode(field).replace(/\0.*$/, "").trim();
	return text ? Number.parseInt(text, 8) : 0;
}

function writeTarOctal(header: Uint8Array, offset: number, length: number, value: number): void {
	const text = value.toString(8).padStart(length - 1, "0");
	for (let i = 0; i < length - 1; i += 1) header[offset + i] = text.charCodeAt(i);
	header[offset + length - 1] = 0;
}

function tarHeader(name: string, size: number, typeflag: string, mtime: number, prefix = ""): Uint8Array {
	const header = new Uint8Array(TAR_BLOCK);
	const put = (offset: number, value: string, length: number) => header.set(textEncoder.encode(value).subarray(0, length), offset);
	put(0, name, 100);
	writeTarOctal(header, 100, 8, typeflag === "5" ? 0o755 : 0o644);
	writeTarOctal(header, 108, 8, 0); // uid
	writeTarOctal(header, 116, 8, 0); // gid
	writeTarOctal(header, 124, 12, size);
	writeTarOctal(header, 136, 12, mtime);
	header.fill(0x20, 148, 156); // checksum field counts as spaces
	header[156] = typeflag.charCodeAt(0);
	put(257, "ustar\0", 6);
	put(263, "00", 2);
	if (prefix) put(345, prefix, 155);
	let checksum = 0;
	for (const byte of header) checksum += byte;
	const checksumText = checksum.toString(8).padStart(6, "0");
	for (let i = 0; i < 6; i += 1) header[148 + i] = checksumText.charCodeAt(i);
	header[154] = 0;
	header[155] = 0x20;
	return header;
}

/** Writes a ustar TAR archive; names too long for ustar fall back to a GNU longname record. */
export function writeTar(entries: ArchiveEntry[]): Uint8Array {
	const parts: Uint8Array[] = [];
	const now = Math.floor(Date.now() / 1000);
	for (const entry of entries) {
		const name = requireSafePath(entry.name);
		const data = entry.directory ? new Uint8Array(0) : entry.data;
		const mtime = entry.mtime ?? now;
		const nameBytes = textEncoder.encode(name);
		if (nameBytes.length > 100) {
			// Try the ustar prefix split at a `/` boundary first.
			let split = -1;
			for (let i = name.length - 1; i > 0; i -= 1) {
				if (name[i] !== "/") continue;
				const prefix = name.slice(0, i);
				const rest = name.slice(i + 1);
				if (textEncoder.encode(prefix).length <= 155 && textEncoder.encode(rest).length <= 100 && rest) { split = i; break; }
			}
			if (split !== -1) {
				parts.push(tarHeader(name.slice(split + 1), data.length, entry.directory ? "5" : "0", mtime, name.slice(0, split)));
			} else {
				const longData = textEncoder.encode(`${name}\0`);
				parts.push(tarHeader("././@LongLink", longData.length, "L", mtime), longData);
				const pad = (TAR_BLOCK - (longData.length % TAR_BLOCK)) % TAR_BLOCK;
				if (pad) parts.push(new Uint8Array(pad));
				parts.push(tarHeader(name.slice(0, 100), data.length, entry.directory ? "5" : "0", mtime));
			}
		} else {
			parts.push(tarHeader(name, data.length, entry.directory ? "5" : "0", mtime));
		}
		if (data.length) {
			parts.push(data);
			const pad = (TAR_BLOCK - (data.length % TAR_BLOCK)) % TAR_BLOCK;
			if (pad) parts.push(new Uint8Array(pad));
		}
	}
	parts.push(new Uint8Array(TAR_BLOCK * 2));
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let cursor = 0;
	for (const part of parts) { out.set(part, cursor); cursor += part.length; }
	return out;
}

/** Reads a TAR archive (ustar + GNU longname + pax path). Links and device entries are skipped, never followed. */
export function readTar(bytes: Uint8Array): ArchiveEntry[] {
	assertArchiveInputSize(bytes.length);
	const entries: ArchiveEntry[] = [];
	let longName: string | null = null;
	let paxPath: string | null = null;
	let paxSize: number | null = null;
	for (let offset = 0; offset + TAR_BLOCK <= bytes.length;) {
		const header = bytes.subarray(offset, offset + TAR_BLOCK);
		if (header.every((byte) => byte === 0)) break;
		// Verify the header checksum (signed-byte variant tolerated for old tars).
		let unsigned = 0;
		let signed = 0;
		for (let i = 0; i < TAR_BLOCK; i += 1) {
			const byte = i >= 148 && i < 156 ? 0x20 : header[i]!;
			unsigned += byte;
			signed += byte > 127 ? byte - 256 : byte;
		}
		const stored = tarOctal(header.subarray(148, 156));
		if (stored !== unsigned && stored !== signed) throw new Error("Corrupt TAR archive (header checksum mismatch)");
		const headerSize = tarOctal(header.subarray(124, 136));
		const typeflagEarly = String.fromCharCode(header[156]!);
		const size = typeflagEarly !== "x" && typeflagEarly !== "g" && paxSize !== null ? paxSize : headerSize;
		const mtime = tarOctal(header.subarray(136, 148));
		const typeflag = String.fromCharCode(header[156]!);
		const dataStart = offset + TAR_BLOCK;
		if (dataStart + size > bytes.length) throw new Error("Corrupt TAR archive (entry overruns the file)");
		const data = bytes.subarray(dataStart, dataStart + size);
		offset = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;

		if (typeflag === "L") { longName = textDecoder.decode(data).replace(/\0.*$/, ""); continue; }
		if (typeflag === "x" || typeflag === "g") {
			// pax extended header: "<len> <key>=<value>\n" records.
			const text = textDecoder.decode(data);
			for (let at = 0; at < text.length;) {
				const space = text.indexOf(" ", at);
				if (space === -1) break;
				const length = Number.parseInt(text.slice(at, space), 10);
				if (!length || at + length > text.length) break;
				const record = text.slice(space + 1, at + length - 1);
				const eq = record.indexOf("=");
				if (eq !== -1 && record.slice(0, eq) === "path" && typeflag === "x") paxPath = record.slice(eq + 1);
				if (eq !== -1 && record.slice(0, eq) === "size" && typeflag === "x") paxSize = Number(record.slice(eq + 1));
				at += length;
			}
			continue;
		}
		const nameField = textDecoder.decode(header.subarray(0, 100)).replace(/\0.*$/, "");
		const prefix = textDecoder.decode(header.subarray(345, 500)).replace(/\0.*$/, "");
		const rawName = paxPath ?? longName ?? (prefix ? `${prefix}/${nameField}` : nameField);
		longName = null;
		paxPath = null;
		paxSize = null;
		if (typeflag === "5") {
			if (isArchiveRootEntry(rawName)) continue;
			const name = requireSafePath(rawName.endsWith("/") ? rawName : `${rawName}/`);
			assertEntryBudget(entries, 0);
			entries.push({ name, data: new Uint8Array(0), directory: true, mtime });
		} else if (typeflag === "0" || typeflag === "\0" || typeflag === "7") {
			const name = requireSafePath(rawName);
			assertEntryBudget(entries, size);
			entries.push({ name, data: data.slice(), directory: false, mtime });
		}
		// Symlinks/hardlinks/devices/fifos are dropped on purpose: re-packing
		// them could point outside the archive.
	}
	return entries;
}

/* ---------------------------------------------------------------- listing -- */

export function archiveListingText(entries: ArchiveEntry[]): string {
	const lines = entries.map((entry) => `${entry.directory ? "dir " : "file"} ${String(entry.data.length).padStart(12)}  ${entry.name}`);
	return `${lines.join("\n")}\n`;
}

export function archiveListingJson(entries: ArchiveEntry[]): string {
	return `${JSON.stringify(entries.map((entry) => ({
		name: entry.name,
		directory: entry.directory,
		size: entry.data.length,
		...(entry.mtime ? { modified: new Date(entry.mtime * 1000).toISOString() } : {}),
	})), null, 2)}\n`;
}
