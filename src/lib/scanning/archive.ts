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

async function inflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
	const zlib = await import("node:zlib").catch(() => null);
	if (!zlib) return null;
	return await new Promise((resolve) => {
		zlib.inflateRaw(Buffer.from(data), { maxOutputLength: THOROUGH_ARCHIVE_LIMITS.maxTotalBytes }, (error, out) => {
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

type ZipMember = { name: string; method: number; compressedSize: number; size: number; localOffset: number; encrypted: boolean };

function zipMembers(bytes: Uint8Array): ZipMember[] | null {
	const tail = bytes.subarray(Math.max(0, bytes.byteLength - 65_557));
	const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
	let eocd = -1;
	for (let index = tail.byteLength - 22; index >= 0; index -= 1) {
		if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break; }
	}
	if (eocd < 0) return null;
	const count = view.getUint16(eocd + 10, true);
	const size = view.getUint32(eocd + 12, true);
	const offset = view.getUint32(eocd + 16, true);
	if (size === 0xffffffff || offset === 0xffffffff || offset + size > bytes.byteLength) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const members: ZipMember[] = [];
	let position = offset;
	for (let seen = 0; seen < count && position + 46 <= offset + size; seen += 1) {
		if (dv.getUint32(position, true) !== 0x02014b50) break;
		const flags = dv.getUint16(position + 8, true);
		const method = dv.getUint16(position + 10, true);
		const compressedSize = dv.getUint32(position + 20, true);
		const uncompressedSize = dv.getUint32(position + 24, true);
		const nameLength = dv.getUint16(position + 28, true);
		const extraLength = dv.getUint16(position + 30, true);
		const commentLength = dv.getUint16(position + 32, true);
		const localOffset = dv.getUint32(position + 42, true);
		if (position + 46 + nameLength > bytes.byteLength) break;
		const name = new TextDecoder().decode(bytes.subarray(position + 46, position + 46 + nameLength));
		members.push({ name, method, compressedSize, size: uncompressedSize, localOffset, encrypted: (flags & 1) !== 0 });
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
