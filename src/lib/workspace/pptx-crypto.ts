/**
 * Decryption of password-encrypted OOXML files (Agile Encryption,
 * MS-OFFCRYPTO §2.3.4) so an encrypted .pptx can be opened and edited in
 * Slides after the user types its password.
 *
 * The password is used in memory for this one call and never stored,
 * logged or returned. Only the modern agile scheme (Office 2010+,
 * AES-CBC + SHA-1/256/384/512) is supported; the legacy standard scheme
 * (RC4/AES with binary EncryptionInfo) is reported as unsupported.
 *
 * An encrypted OOXML file is an OLE Compound File with two streams:
 * `\EncryptionInfo` (version header + XML descriptor) and
 * `\EncryptedPackage` (8-byte plaintext length + AES-CBC segments of
 * 4096 bytes, each with its own derived IV).
 */

import { isOleContainer } from "./slides-wave1";

export class PptxDecryptError extends Error {
	constructor(readonly code: "not_encrypted" | "unsupported" | "wrong_password" | "corrupt") {
		super(`PPTX decrypt failed: ${code}`);
		this.name = "PptxDecryptError";
	}
}

/* ------------------------------------------------------- OLE compound file */

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;

type OleStreams = Map<string, Uint8Array>;

/** Minimal read-only CFB parser: directory + FAT + miniFAT streams. */
export function readOleStreams(bytes: Uint8Array): OleStreams {
	if (!isOleContainer(bytes) || bytes.length < 512) throw new PptxDecryptError("not_encrypted");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const sectorShift = view.getUint16(30, true);
	const miniSectorShift = view.getUint16(32, true);
	const sectorSize = 1 << sectorShift;
	const miniSectorSize = 1 << miniSectorShift;
	const numFatSectors = view.getUint32(44, true);
	const firstDirSector = view.getUint32(48, true);
	const miniCutoff = view.getUint32(56, true);
	const firstMiniFatSector = view.getUint32(60, true);
	const numMiniFatSectors = view.getUint32(64, true);
	const firstDifatSector = view.getUint32(68, true);
	if (sectorSize < 128 || sectorSize > 4096 || miniSectorSize < 16 || miniSectorSize > sectorSize) {
		throw new PptxDecryptError("corrupt");
	}
	const sectorOffset = (sector: number) => 512 + sector * sectorSize;
	const readSector = (sector: number): Uint8Array => {
		const start = sectorOffset(sector);
		if (start < 0 || start + sectorSize > bytes.length) throw new PptxDecryptError("corrupt");
		return bytes.subarray(start, start + sectorSize);
	};

	// DIFAT: 109 FAT sector ids in the header, then chained DIFAT sectors.
	const fatSectorIds: number[] = [];
	for (let i = 0; i < 109; i += 1) {
		const id = view.getUint32(76 + i * 4, true);
		if (id !== FREE_SECT) fatSectorIds.push(id);
	}
	let difatSector = firstDifatSector;
	let guard = 0;
	while (difatSector !== END_OF_CHAIN && difatSector !== FREE_SECT && guard < 10_000) {
		guard += 1;
		const sector = readSector(difatSector);
		const entriesPerSector = sectorSize / 4 - 1;
		const sectorView = new DataView(sector.buffer, sector.byteOffset, sector.byteLength);
		for (let i = 0; i < entriesPerSector; i += 1) {
			const id = sectorView.getUint32(i * 4, true);
			if (id !== FREE_SECT) fatSectorIds.push(id);
		}
		difatSector = sectorView.getUint32(entriesPerSector * 4, true);
	}
	const fat: number[] = [];
	for (const id of fatSectorIds.slice(0, Math.max(numFatSectors, fatSectorIds.length))) {
		const sector = readSector(id);
		const sectorView = new DataView(sector.buffer, sector.byteOffset, sector.byteLength);
		for (let i = 0; i < sectorSize / 4; i += 1) fat.push(sectorView.getUint32(i * 4, true));
	}
	const readChain = (startSector: number, size: number): Uint8Array => {
		const chunks: Uint8Array[] = [];
		let sector = startSector;
		let remaining = size;
		let steps = 0;
		while (sector !== END_OF_CHAIN && sector !== FREE_SECT && remaining > 0) {
			if (steps > fat.length + 1) throw new PptxDecryptError("corrupt");
			steps += 1;
			const data = readSector(sector);
			chunks.push(data.subarray(0, Math.min(sectorSize, remaining)));
			remaining -= sectorSize;
			sector = fat[sector] ?? END_OF_CHAIN;
		}
		const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
		let pos = 0;
		for (const chunk of chunks) {
			out.set(chunk, pos);
			pos += chunk.length;
		}
		return out.subarray(0, size);
	};

	// Directory entries (128 bytes each).
	type DirEntry = { name: string; type: number; startSector: number; size: number };
	const entries: DirEntry[] = [];
	const dirBytes = readChain(firstDirSector, bytes.length);
	for (let offset = 0; offset + 128 <= dirBytes.length; offset += 128) {
		const entryView = new DataView(dirBytes.buffer, dirBytes.byteOffset + offset, 128);
		const nameLength = entryView.getUint16(64, true);
		if (nameLength < 2 || nameLength > 64) continue;
		let name = "";
		for (let i = 0; i < nameLength - 2; i += 2) {
			name += String.fromCharCode(entryView.getUint16(i, true));
		}
		entries.push({
			name,
			type: entryView.getUint8(66),
			startSector: entryView.getUint32(116, true),
			size: Number(entryView.getBigUint64(120, true)),
		});
	}
	const root = entries.find((entry) => entry.type === 5);
	const miniStream = root ? readChain(root.startSector, root.size) : new Uint8Array();
	const miniFat: number[] = [];
	if (firstMiniFatSector !== END_OF_CHAIN && numMiniFatSectors > 0) {
		const miniFatBytes = readChain(firstMiniFatSector, numMiniFatSectors * sectorSize);
		const miniFatView = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
		for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(miniFatView.getUint32(i, true));
	}
	const readMiniChain = (startSector: number, size: number): Uint8Array => {
		const out = new Uint8Array(size);
		let sector = startSector;
		let pos = 0;
		let steps = 0;
		while (sector !== END_OF_CHAIN && sector !== FREE_SECT && pos < size) {
			if (steps > miniFat.length + 1) throw new PptxDecryptError("corrupt");
			steps += 1;
			const start = sector * miniSectorSize;
			const chunk = miniStream.subarray(start, Math.min(start + miniSectorSize, miniStream.length));
			out.set(chunk.subarray(0, Math.min(chunk.length, size - pos)), pos);
			pos += miniSectorSize;
			sector = miniFat[sector] ?? END_OF_CHAIN;
		}
		return out;
	};

	const streams: OleStreams = new Map();
	for (const entry of entries) {
		if (entry.type !== 2) continue; // stream
		if (entry.size > 64 * 1024 * 1024) throw new PptxDecryptError("corrupt");
		streams.set(
			entry.name,
			entry.size < miniCutoff ? readMiniChain(entry.startSector, entry.size) : readChain(entry.startSector, entry.size),
		);
	}
	return streams;
}

/** True when the bytes are an OLE container carrying OOXML encryption streams. */
export function isEncryptedOoxml(bytes: Uint8Array): boolean {
	if (!isOleContainer(bytes)) return false;
	try {
		const streams = readOleStreams(bytes);
		return streams.has("EncryptionInfo") && streams.has("EncryptedPackage");
	} catch {
		return false;
	}
}

/* --------------------------------------------------------- agile decryption */

const BLOCK_KEY_VERIFIER_INPUT = new Uint8Array([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]);
const BLOCK_KEY_VERIFIER_VALUE = new Uint8Array([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]);
const BLOCK_KEY_KEY_VALUE = new Uint8Array([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]);

const HASH_ALGORITHMS: Record<string, string> = {
	"SHA-1": "SHA-1",
	SHA1: "SHA-1",
	"SHA-256": "SHA-256",
	SHA256: "SHA-256",
	"SHA-384": "SHA-384",
	SHA384: "SHA-384",
	"SHA-512": "SHA-512",
	SHA512: "SHA-512",
};

type CipherParams = {
	salt: Uint8Array;
	hashAlgorithm: string;
	keyBits: number;
	blockSize: number;
};

function base64ToBytes(value: string): Uint8Array {
	const binary = atob(value);
	return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

function xmlAttrs(xml: string, elementPattern: RegExp): Record<string, string> | null {
	const match = elementPattern.exec(xml);
	if (!match) return null;
	const attrs: Record<string, string> = {};
	for (const attr of match[0].matchAll(/([\w:-]+)="([^"]*)"/g)) {
		attrs[attr[1]!.split(":").pop()!] = attr[2]!;
	}
	return attrs;
}

function cipherParams(attrs: Record<string, string>): CipherParams {
	const hashAlgorithm = HASH_ALGORITHMS[(attrs.hashAlgorithm ?? "SHA512").toUpperCase()];
	if (!hashAlgorithm) throw new PptxDecryptError("unsupported");
	if ((attrs.cipherAlgorithm ?? "AES").toUpperCase() !== "AES") throw new PptxDecryptError("unsupported");
	if ((attrs.cipherChaining ?? "ChainingModeCBC") !== "ChainingModeCBC") throw new PptxDecryptError("unsupported");
	const keyBits = Number(attrs.keyBits ?? 256);
	const blockSize = Number(attrs.blockSize ?? 16);
	if (![128, 192, 256].includes(keyBits) || blockSize !== 16) throw new PptxDecryptError("unsupported");
	if (!attrs.saltValue) throw new PptxDecryptError("corrupt");
	return { salt: base64ToBytes(attrs.saltValue), hashAlgorithm, keyBits, blockSize };
}

async function hash(algorithm: string, ...parts: Uint8Array[]): Promise<Uint8Array> {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const data = new Uint8Array(total);
	let pos = 0;
	for (const part of parts) {
		data.set(part, pos);
		pos += part.length;
	}
	return new Uint8Array(await crypto.subtle.digest(algorithm, data));
}

function utf16le(text: string): Uint8Array {
	const out = new Uint8Array(text.length * 2);
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		out[i * 2] = code & 0xff;
		out[i * 2 + 1] = code >> 8;
	}
	return out;
}

function le32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value, true);
	return out;
}

/** MS-OFFCRYPTO §2.3.4.11 password key derivation for one block key. */
async function derivePasswordKey(
	password: string,
	params: CipherParams,
	spinCount: number,
	blockKey: Uint8Array,
): Promise<Uint8Array> {
	let current = await hash(params.hashAlgorithm, params.salt, utf16le(password));
	for (let i = 0; i < spinCount; i += 1) {
		current = await hash(params.hashAlgorithm, le32(i), current);
	}
	const final = await hash(params.hashAlgorithm, current, blockKey);
	const keyBytes = params.keyBits / 8;
	if (final.length >= keyBytes) return final.subarray(0, keyBytes);
	// Short hash (SHA-1 with a 256-bit key): pad with 0x36 per spec.
	const padded = new Uint8Array(keyBytes).fill(0x36);
	padded.set(final);
	return padded;
}

async function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	// "encrypt" is needed for the crafted-padding-block trick below.
	const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "AES-CBC" }, false, [
		"decrypt",
		"encrypt",
	]);
	return decryptCbcNoPadding(cryptoKey, iv, data);
}

/**
 * AES-CBC decryption without padding removal using WebCrypto only.
 *
 * Trick: to decrypt blocks B1..Bn we ask WebCrypto to decrypt
 * B1..Bn || X where X is chosen so the final plaintext block is a valid
 * PKCS#7 padding block. X = AES_encrypt(P XOR Bn) would need encryption of
 * a chosen block — which WebCrypto CAN do (AES-CBC encrypt of one block
 * with IV=Bn encrypts P XOR Bn). Choosing P = 16 bytes of 0x10 gives a
 * final block WebCrypto accepts and strips, leaving B1..Bn plaintext.
 */
async function decryptCbcNoPadding(key: CryptoKey, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	if (data.length === 0 || data.length % 16 !== 0) throw new PptxDecryptError("corrupt");
	const lastBlock = data.subarray(data.length - 16);
	const paddingBlock = new Uint8Array(16).fill(16);
	const crafted = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-CBC", iv: lastBlock as BufferSource }, key, paddingBlock as BufferSource),
	);
	// WebCrypto encrypt appends its own padding block; the first block is
	// AES(paddingBlock XOR lastBlock), exactly the X we need.
	const extended = new Uint8Array(data.length + 16);
	extended.set(data);
	extended.set(crafted.subarray(0, 16), data.length);
	const plain = new Uint8Array(
		await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv as BufferSource }, key, extended as BufferSource),
	);
	return plain.subarray(0, data.length);
}

/**
 * Decrypts an agile-encrypted OOXML package. Returns the plaintext zip
 * bytes. Throws PptxDecryptError with `wrong_password` when the verifier
 * does not match (the password itself is never retained).
 */
export async function decryptAgileOoxml(bytes: Uint8Array, password: string): Promise<Uint8Array> {
	const streams = readOleStreams(bytes);
	const info = streams.get("EncryptionInfo");
	const encryptedPackage = streams.get("EncryptedPackage");
	if (!info || !encryptedPackage) throw new PptxDecryptError("not_encrypted");
	if (info.length < 8) throw new PptxDecryptError("corrupt");
	const infoView = new DataView(info.buffer, info.byteOffset, info.byteLength);
	const versionMajor = infoView.getUint16(0, true);
	const versionMinor = infoView.getUint16(2, true);
	if (versionMajor !== 4 || versionMinor !== 4) throw new PptxDecryptError("unsupported");
	const xml = new TextDecoder().decode(info.subarray(8));
	const keyDataAttrs = xmlAttrs(xml, /<[^>]*:?keyData\b[^>]*>/);
	const encryptedKeyAttrs = xmlAttrs(xml, /<[^>]*:?encryptedKey\b[^>]*>/);
	if (!keyDataAttrs || !encryptedKeyAttrs) throw new PptxDecryptError("corrupt");
	const keyData = cipherParams(keyDataAttrs);
	const passwordParams = cipherParams(encryptedKeyAttrs);
	const spinCount = Number(encryptedKeyAttrs.spinCount ?? 100_000);
	if (!Number.isInteger(spinCount) || spinCount < 0 || spinCount > 10_000_000) throw new PptxDecryptError("corrupt");
	const verifierInput = encryptedKeyAttrs.encryptedVerifierHashInput;
	const verifierValue = encryptedKeyAttrs.encryptedVerifierHashValue;
	const keyValue = encryptedKeyAttrs.encryptedKeyValue;
	if (!verifierInput || !verifierValue || !keyValue) throw new PptxDecryptError("corrupt");

	const iv = passwordParams.salt.subarray(0, 16);
	const [verifierKey, verifierHashKey, keyEncryptionKey] = await Promise.all([
		derivePasswordKey(password, passwordParams, spinCount, BLOCK_KEY_VERIFIER_INPUT),
		derivePasswordKey(password, passwordParams, spinCount, BLOCK_KEY_VERIFIER_VALUE),
		derivePasswordKey(password, passwordParams, spinCount, BLOCK_KEY_KEY_VALUE),
	]);
	const verifierPlain = await aesCbcDecrypt(verifierKey, iv, base64ToBytes(verifierInput));
	const verifierHashPlain = await aesCbcDecrypt(verifierHashKey, iv, base64ToBytes(verifierValue));
	const expectedHash = await hash(passwordParams.hashAlgorithm, verifierPlain);
	const hashMatches =
		verifierHashPlain.length >= expectedHash.length &&
		expectedHash.every((byte, i) => verifierHashPlain[i] === byte);
	if (!hashMatches) throw new PptxDecryptError("wrong_password");
	const secretKey = (await aesCbcDecrypt(keyEncryptionKey, iv, base64ToBytes(keyValue))).subarray(
		0,
		keyData.keyBits / 8,
	);

	if (encryptedPackage.length < 8) throw new PptxDecryptError("corrupt");
	const packageView = new DataView(encryptedPackage.buffer, encryptedPackage.byteOffset, encryptedPackage.byteLength);
	const plainSize = Number(packageView.getBigUint64(0, true));
	if (!Number.isSafeInteger(plainSize) || plainSize < 0 || plainSize > 64 * 1024 * 1024) {
		throw new PptxDecryptError("corrupt");
	}
	const ciphertext = encryptedPackage.subarray(8);
	const segmentSize = 4096;
	const plain = new Uint8Array(Math.ceil(plainSize / segmentSize) * segmentSize);
	for (let segment = 0, offset = 0; offset < ciphertext.length; segment += 1, offset += segmentSize) {
		const chunk = ciphertext.subarray(offset, Math.min(offset + segmentSize, ciphertext.length));
		if (chunk.length % 16 !== 0) throw new PptxDecryptError("corrupt");
		const segmentIv = (await hash(keyData.hashAlgorithm, keyData.salt, le32(segment))).subarray(0, 16);
		const decrypted = await aesCbcDecrypt(secretKey, segmentIv, chunk);
		plain.set(decrypted, offset);
		if (offset + segmentSize >= plainSize && offset + segmentSize >= ciphertext.length) break;
	}
	return plain.subarray(0, plainSize);
}
