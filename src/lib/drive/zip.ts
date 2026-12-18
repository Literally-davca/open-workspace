import { deflateRawSync } from "node:zlib";

/**
 * Minimal ZIP writer (store + deflate) for bulk Drive downloads. Entries are
 * buffered in memory, so callers cap the total size before collecting bytes.
 * Duplicate paths are disambiguated with " (2)", " (3)", … like desktop
 * archivers do, instead of silently shadowing each other.
 */

export type ZipEntry = { path: string; bytes: Uint8Array; modifiedAt?: Date };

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

function dosDateTime(date: Date): { time: number; day: number } {
	const year = Math.max(1980, Math.min(2107, date.getFullYear()));
	return {
		time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
		day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
	};
}

/** "a/b.txt" taken twice becomes "a/b.txt" and "a/b (2).txt". */
export function dedupeZipPaths(paths: string[]): string[] {
	// Reserve every input name up front: with inputs
	// ["a.txt", "a.txt", "a (2).txt"] the second entry's generated name
	// must skip "a (2).txt" so it cannot shadow the third entry's real name.
	const reserved = new Set(paths.map((path) => path.toLowerCase()));
	const seen = new Set<string>();
	return paths.map((path) => {
		if (!seen.has(path.toLowerCase())) {
			seen.add(path.toLowerCase());
			return path;
		}
		const slash = path.lastIndexOf("/");
		const dot = path.lastIndexOf(".");
		for (let count = 2; ; count += 1) {
			const candidate = dot > slash + 1
				? `${path.slice(0, dot)} (${count})${path.slice(dot)}`
				: `${path} (${count})`;
			if (!reserved.has(candidate.toLowerCase()) && !seen.has(candidate.toLowerCase())) {
				seen.add(candidate.toLowerCase());
				return candidate;
			}
		}
	});
}

export function buildZip(entries: ZipEntry[]): Uint8Array {
	const paths = dedupeZipPaths(entries.map((entry) => entry.path.replace(/\\/g, "/").replace(/^\/+/, "") || "file"));
	const chunks: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	entries.forEach((entry, index) => {
		const nameBytes = new TextEncoder().encode(paths[index]!);
		const crc = crc32(entry.bytes);
		// Already-compressed media gains nothing from deflate; keep it stored.
		let method = 0;
		let payload: Uint8Array = entry.bytes;
		if (entry.bytes.byteLength > 64) {
			try {
				const deflated = deflateRawSync(entry.bytes, { level: 6 });
				if (deflated.byteLength < entry.bytes.byteLength) {
					method = 8;
					payload = deflated;
				}
			} catch {
				method = 0;
				payload = entry.bytes;
			}
		}
		const { time, day } = dosDateTime(entry.modifiedAt ?? new Date());
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // UTF-8 names
		local.setUint16(8, method, true);
		local.setUint16(10, time, true);
		local.setUint16(12, day, true);
		local.setUint32(14, crc, true);
		local.setUint32(18, payload.byteLength, true);
		local.setUint32(22, entry.bytes.byteLength, true);
		local.setUint16(26, nameBytes.byteLength, true);
		chunks.push(new Uint8Array(local.buffer), nameBytes, payload);

		const header = new DataView(new ArrayBuffer(46));
		header.setUint32(0, 0x02014b50, true);
		header.setUint16(4, 20, true);
		header.setUint16(6, 20, true);
		header.setUint16(8, 0x0800, true);
		header.setUint16(10, method, true);
		header.setUint16(12, time, true);
		header.setUint16(14, day, true);
		header.setUint32(16, crc, true);
		header.setUint32(20, payload.byteLength, true);
		header.setUint32(24, entry.bytes.byteLength, true);
		header.setUint16(28, nameBytes.byteLength, true);
		header.setUint32(42, offset, true);
		central.push(new Uint8Array(header.buffer), nameBytes);
		offset += 30 + nameBytes.byteLength + payload.byteLength;
	});
	const centralSize = central.reduce((sum, chunk) => sum + chunk.byteLength, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, entries.length, true);
	end.setUint16(10, entries.length, true);
	end.setUint32(12, centralSize, true);
	end.setUint32(16, offset, true);
	const all = [...chunks, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(all.reduce((sum, chunk) => sum + chunk.byteLength, 0));
	let position = 0;
	for (const chunk of all) {
		out.set(chunk, position);
		position += chunk.byteLength;
	}
	return out;
}
