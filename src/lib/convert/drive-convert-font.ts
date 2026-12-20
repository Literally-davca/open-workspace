/**
 * Font conversion between SFNT (TTF/OTF) and WOFF 1.0, implemented from the
 * W3C WOFF specification: the same tables, zlib-compressed per table via
 * CompressionStream. WOFF2 is deliberately not offered: it needs brotli
 * (still missing from Chrome's CompressionStream) *and* reversal of the
 * transformed glyf/loca tables, which is a font engine of its own — faking
 * it would produce broken fonts, so wOF2 input gets a clear refusal.
 */
import { compressBytes, decompressBytes } from "./drive-convert-archive";

const MAX_FONT_BYTES = 64 * 1024 * 1024;

type SfntTable = { tag: string; checksum: number; data: Uint8Array };

function tagAt(bytes: Uint8Array, offset: number): string {
	return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
}

function writeTag(out: Uint8Array, offset: number, tag: string): void {
	for (let i = 0; i < 4; i += 1) out[offset + i] = tag.charCodeAt(i);
}

/** OpenType table checksum: big-endian uint32 sum, zero-padded to 4 bytes. */
export function sfntChecksum(data: Uint8Array): number {
	let sum = 0;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const whole = Math.floor(data.length / 4);
	for (let i = 0; i < whole; i += 1) sum = (sum + view.getUint32(i * 4, false)) >>> 0;
	const rest = data.length % 4;
	if (rest) {
		let last = 0;
		for (let i = 0; i < rest; i += 1) last = (last << 8) | data[whole * 4 + i]!;
		sum = (sum + ((last << (8 * (4 - rest))) >>> 0)) >>> 0;
	}
	return sum >>> 0;
}

function parseSfnt(bytes: Uint8Array): { flavor: number; tables: SfntTable[] } {
	if (bytes.length > MAX_FONT_BYTES) throw new Error("Font is too large to convert in the browser (limit 64 MB)");
	if (bytes.length < 12) throw new Error("Not a TTF/OTF font");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const flavor = view.getUint32(0, false);
	if (flavor === 0x74746366) throw new Error("TrueType Collections (.ttc) cannot be converted; extract a single font first"); // 'ttcf'
	if (flavor === 0x774f4632) throw new Error("WOFF2 fonts cannot be converted in the browser yet (brotli + glyf transform); use a desktop tool such as fonttools"); // 'wOF2'
	if (![0x00010000, 0x4f54544f, 0x74727565, 0x74797031].includes(flavor)) throw new Error("Not a TTF/OTF font");
	const count = view.getUint16(4, false);
	if (12 + count * 16 > bytes.length) throw new Error("Corrupt font (table directory overruns the file)");
	const tables: SfntTable[] = [];
	for (let i = 0; i < count; i += 1) {
		const at = 12 + i * 16;
		const tag = tagAt(bytes, at);
		const checksum = view.getUint32(at + 4, false);
		const offset = view.getUint32(at + 8, false);
		const length = view.getUint32(at + 12, false);
		if (offset + length > bytes.length) throw new Error(`Corrupt font (table ${tag} overruns the file)`);
		tables.push({ tag, checksum, data: bytes.subarray(offset, offset + length) });
	}
	return { flavor, tables };
}

const pad4 = (length: number) => (4 - (length % 4)) % 4;

/** TTF/OTF -> WOFF 1.0. Tables are zlib-compressed only when that shrinks them. */
export async function sfntToWoff(bytes: Uint8Array): Promise<Uint8Array> {
	const { flavor, tables } = parseSfnt(bytes);
	const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
	const payloads: Uint8Array[] = [];
	for (const table of sorted) {
		if (table.data.length > 64) {
			const compressed = await compressBytes(table.data, "deflate");
			payloads.push(compressed.length < table.data.length ? compressed : table.data);
		} else payloads.push(table.data);
	}
	const headerSize = 44 + sorted.length * 20;
	const totalSfntSize = 12 + sorted.length * 16 + sorted.reduce((sum, table) => sum + table.data.length + pad4(table.data.length), 0);
	const totalSize = headerSize + payloads.reduce((sum, payload) => sum + payload.length + pad4(payload.length), 0);
	const out = new Uint8Array(totalSize);
	const view = new DataView(out.buffer);
	writeTag(out, 0, "wOFF");
	view.setUint32(4, flavor, false);
	view.setUint32(8, totalSize, false);
	view.setUint16(12, sorted.length, false);
	view.setUint32(16, totalSfntSize, false);
	// major/minor version from the head table's fontRevision when present.
	const head = sorted.find((table) => table.tag === "head");
	if (head && head.data.length >= 8) {
		const revision = new DataView(head.data.buffer, head.data.byteOffset).getUint32(4, false);
		view.setUint16(20, revision >>> 16, false);
		view.setUint16(22, revision & 0xffff, false);
	}
	let offset = headerSize;
	sorted.forEach((table, index) => {
		const at = 44 + index * 20;
		const payload = payloads[index]!;
		writeTag(out, at, table.tag);
		view.setUint32(at + 4, offset, false);
		view.setUint32(at + 8, payload.length, false);
		view.setUint32(at + 12, table.data.length, false);
		view.setUint32(at + 16, table.checksum, false);
		out.set(payload, offset);
		offset += payload.length + pad4(payload.length);
	});
	return out;
}

/** WOFF 1.0 -> TTF/OTF (flavour preserved), with a recomputed checkSumAdjustment. */
export async function woffToSfnt(bytes: Uint8Array): Promise<Uint8Array> {
	if (bytes.length > MAX_FONT_BYTES) throw new Error("Font is too large to convert in the browser (limit 64 MB)");
	if (bytes.length < 44 || tagAt(bytes, 0) !== "wOFF") {
		if (bytes.length >= 4 && tagAt(bytes, 0) === "wOF2") {
			throw new Error("WOFF2 fonts cannot be converted in the browser yet (brotli + glyf transform); use a desktop tool such as fonttools");
		}
		throw new Error("Not a WOFF font");
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const flavor = view.getUint32(4, false);
	const count = view.getUint16(12, false);
	if (44 + count * 20 > bytes.length) throw new Error("Corrupt WOFF font (table directory overruns the file)");
	const tables: SfntTable[] = [];
	for (let i = 0; i < count; i += 1) {
		const at = 44 + i * 20;
		const tag = tagAt(bytes, at);
		const offset = view.getUint32(at + 4, false);
		const compressedLength = view.getUint32(at + 8, false);
		const originalLength = view.getUint32(at + 12, false);
		if (offset + compressedLength > bytes.length) throw new Error(`Corrupt WOFF font (table ${tag} overruns the file)`);
		const payload = bytes.subarray(offset, offset + compressedLength);
		const data = compressedLength === originalLength ? payload.slice() : await decompressBytes(payload, "deflate", originalLength);
		if (data.length !== originalLength) throw new Error(`Corrupt WOFF font (table ${tag} size mismatch)`);
		tables.push({ tag, checksum: 0, data });
	}
	const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
	// The head table's checkSumAdjustment must be zero while checksumming.
	const head = sorted.find((table) => table.tag === "head");
	if (head && head.data.length >= 12) head.data.fill(0, 8, 12);
	const totalSize = 12 + sorted.length * 16 + sorted.reduce((sum, table) => sum + table.data.length + pad4(table.data.length), 0);
	const out = new Uint8Array(totalSize);
	const outView = new DataView(out.buffer);
	outView.setUint32(0, flavor, false);
	outView.setUint16(4, sorted.length, false);
	const maxPow2 = Math.floor(Math.log2(Math.max(1, sorted.length)));
	outView.setUint16(6, 16 * 2 ** maxPow2, false); // searchRange
	outView.setUint16(8, maxPow2, false); // entrySelector
	outView.setUint16(10, 16 * sorted.length - 16 * 2 ** maxPow2, false); // rangeShift
	let offset = 12 + sorted.length * 16;
	sorted.forEach((table, index) => {
		const at = 12 + index * 16;
		writeTag(out, at, table.tag);
		outView.setUint32(at + 4, sfntChecksum(table.data), false);
		outView.setUint32(at + 8, offset, false);
		outView.setUint32(at + 12, table.data.length, false);
		out.set(table.data, offset);
		offset += table.data.length + pad4(table.data.length);
	});
	if (head && head.data.length >= 12) {
		const headOffset = 12 + sorted.indexOf(head) * 16;
		const headDataOffset = outView.getUint32(headOffset + 8, false);
		const adjustment = (0xb1b0afba - sfntChecksum(out)) >>> 0;
		outView.setUint32(headDataOffset + 8, adjustment, false);
	}
	return out;
}
