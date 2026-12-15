import { assessAttachmentRisk, inspectZipDirectory } from "@/lib/email/attachment-risk";
import type { ScanVerdict } from "./types";

/**
 * In-process heuristics for the mild level (and the base of every level): the existing
 * attachment-risk rules plus content checks that need no external service — magic bytes
 * vs. the claimed extension, Office macros inside OOXML packages, script/HTML payloads
 * hiding behind document names, and the EICAR test signature.
 */

export type HeuristicResult = { verdict: Extract<ScanVerdict, "clean" | "suspicious" | "malicious">; reasons: string[] };

/** The harmless industry-standard antivirus test file (EICAR). */
export const EICAR_STRING = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
export const EICAR_SHA256 = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f";

const rank = { clean: 0, suspicious: 1, malicious: 2 } as const;

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
	return magic.every((byte, index) => bytes[index] === byte);
}

function extensionOf(filename: string): string {
	const parts = filename.toLowerCase().trim().split(".");
	return parts.length > 1 ? parts[parts.length - 1].replace(/\s+$/, "") : "";
}

/** Real type from magic bytes, for the formats that matter to disguise checks. */
export function sniffType(bytes: Uint8Array): string | null {
	if (startsWith(bytes, [0x4d, 0x5a])) return "pe"; // MZ — Windows executable
	if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) return "elf";
	if (startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
		startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) || startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe])) return "macho";
	if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf"; // %PDF
	if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return "zip";
	if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return "ole"; // legacy Office compound file
	if (startsWith(bytes, [0x52, 0x61, 0x72, 0x21])) return "rar";
	if (startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf])) return "7z";
	if (startsWith(bytes, [0x1f, 0x8b])) return "gzip";
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "png";
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
	if (startsWith(bytes, [0x23, 0x21])) return "script"; // #!
	return null;
}

const ZIP_FAMILY = new Set(["zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "jar", "epub", "docm", "xlsm", "pptm"]);
const OLE_FAMILY = new Set(["doc", "xls", "ppt", "msi", "msg"]);
const EXECUTABLE_SNIFF = new Set(["pe", "elf", "macho"]);

/** Names inside a ZIP held fully in memory (central directory only, nothing extracted). */
export function zipEntryNames(bytes: Uint8Array): string[] | null {
	const tail = bytes.subarray(Math.max(0, bytes.byteLength - 65_557));
	const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
	let eocd = -1;
	for (let index = tail.byteLength - 22; index >= 0; index -= 1) {
		if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break; }
	}
	if (eocd < 0) return null;
	const entries = view.getUint16(eocd + 10, true);
	const size = view.getUint32(eocd + 12, true);
	const offset = view.getUint32(eocd + 16, true);
	if (size === 0xffffffff || offset === 0xffffffff || entries > 10_000 || offset + size > bytes.byteLength) return null;
	const directory = bytes.subarray(offset, offset + size);
	const dv = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
	const names: string[] = [];
	let position = 0;
	for (let seen = 0; seen < entries && position + 46 <= directory.byteLength; seen += 1) {
		if (dv.getUint32(position, true) !== 0x02014b50) break;
		const nameLength = dv.getUint16(position + 28, true);
		const extraLength = dv.getUint16(position + 30, true);
		const commentLength = dv.getUint16(position + 32, true);
		if (position + 46 + nameLength > directory.byteLength) break;
		names.push(new TextDecoder().decode(directory.subarray(position + 46, position + 46 + nameLength)));
		position += 46 + nameLength + extraLength + commentLength;
	}
	return names;
}

export function heuristicScan(input: { filename: string; contentType?: string; bytes: Uint8Array; sha256?: string }): HeuristicResult {
	const reasons: string[] = [];
	let verdict: HeuristicResult["verdict"] = "clean";
	const raise = (next: HeuristicResult["verdict"], reason: string) => {
		if (rank[next] > rank[verdict]) verdict = next;
		if (!reasons.includes(reason)) reasons.push(reason);
	};

	if (input.sha256?.toLowerCase() === EICAR_SHA256) raise("malicious", "EICAR antivirus test file.");
	else if (input.bytes.byteLength <= 1024 * 1024 && new TextDecoder("latin1").decode(input.bytes).includes(EICAR_STRING)) {
		raise("malicious", "Contains the EICAR antivirus test signature.");
	}

	const byName = assessAttachmentRisk({ filename: input.filename, type: input.contentType });
	if (byName.level === "blocked") for (const reason of byName.reasons) raise("suspicious", reason);
	else if (byName.level === "warning") for (const reason of byName.reasons) raise("suspicious", reason);

	const ext = extensionOf(input.filename);
	const sniffed = sniffType(input.bytes);
	if (sniffed && EXECUTABLE_SNIFF.has(sniffed) && !["exe", "dll", "scr", "com", "msi", "app", "dmg", "bin", ""].includes(ext)) {
		raise("malicious", `File content is a ${sniffed === "pe" ? "Windows program" : "program binary"} but the name claims .${ext || "no extension"}.`);
	}
	if (sniffed === "zip" && ext && !ZIP_FAMILY.has(ext)) {
		raise("suspicious", `File content is a ZIP archive but the name claims .${ext}.`);
	}
	if (sniffed === "ole" && ext && !OLE_FAMILY.has(ext)) {
		raise("suspicious", `File content is a legacy Office/OLE container but the name claims .${ext}.`);
	}
	if (ZIP_FAMILY.has(ext) && sniffed !== "zip" && input.bytes.byteLength > 0 && ["docx", "xlsx", "pptx", "zip"].includes(ext)) {
		raise("suspicious", `Name claims .${ext} (a ZIP-based format) but the content is not a ZIP archive.`);
	}
	if (sniffed === "script" && !["sh", "bash", "py", "pl", "rb", "txt", ""].includes(ext)) {
		raise("suspicious", `File content is a script but the name claims .${ext}.`);
	}
	// HTML payload behind a document name: classic phishing attachment.
	if (["pdf", "doc", "docx", "xls", "xlsx", "txt"].includes(ext)) {
		const head = new TextDecoder("latin1").decode(input.bytes.subarray(0, 512)).trimStart().toLowerCase();
		if (head.startsWith("<!doctype html") || head.startsWith("<html")) {
			raise("suspicious", "File content is an HTML page but the name claims a document.");
		}
	}

	if (sniffed === "zip") {
		const names = zipEntryNames(input.bytes);
		if (names) {
			if (names.some((name) => /(^|\/)vbaProject\.bin$/i.test(name))) {
				raise("suspicious", "Office document contains macros (vbaProject.bin).");
			}
			if (names.some((name) => /(^|\/)word\/embeddings\//i.test(name) || /(^|\/)xl\/embeddings\//i.test(name))) {
				raise("suspicious", "Office document contains embedded objects.");
			}
		}
		const tail = input.bytes.subarray(Math.max(0, input.bytes.byteLength - 65_557));
		const inner = inspectZipDirectory(tail, (offset, size) =>
			offset + size <= input.bytes.byteLength ? input.bytes.subarray(offset, offset + size) : null);
		if (inner.level !== "ok") for (const reason of inner.reasons) raise("suspicious", reason);
	}

	return { verdict, reasons: reasons.slice(0, 8) };
}
