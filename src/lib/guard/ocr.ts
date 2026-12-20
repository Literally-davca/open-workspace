/*
 * OpenGuard file text extraction. Reuses the OCR abstraction from
 * src/lib/workspace/forms-ai.ts (David's chain: PaddleOCR PP-OCR via
 * ONNX/RapidOCR as an optional profile -> Tesseract -> PDF text layer).
 * No OCR engine is bundled and no models are downloaded; with OCR_PROFILE
 * off, images and scanned PDFs simply cannot be scanned, and the caller
 * decides via decideUnscanned() (fail-closed only for block/quarantine).
 */

import { binaryFileText, isPdfBytes, pdfText, type BinaryKind } from "@/lib/agent/binary-file-text";
import {
	getOcrProvider,
	ocrChain,
	parseOcrConfig,
	type OcrConfig,
	type OcrProviderKind,
} from "@/lib/workspace/forms-ai";
import { GUARD_MAX_SCAN_CHARS } from "./core";

export type GuardTextExtraction = {
	/** Extracted text, or null when nothing could be extracted. */
	text: string | null;
	/** scanned | ocr:<provider> | text-layer | office | skipped-no-ocr | skipped-unsupported */
	status: string;
};

export { GUARD_MAX_FILE_BYTES } from "./core";

const OFFICE_KINDS: Record<string, BinaryKind> = {
	docx: "docx", xlsx: "xlsx", pptx: "pptx", odt: "odt", ods: "ods", odp: "odp", rtf: "rtf",
};

function extensionOf(name: string): string {
	return name.toLowerCase().split(".").pop() ?? "";
}

function isTextLike(contentType: string, name: string): boolean {
	return (
		contentType.startsWith("text/") ||
		contentType === "application/json" ||
		["txt", "md", "csv", "json", "log", "xml", "html", "htm"].includes(extensionOf(name))
	);
}

function isImage(contentType: string, name: string): boolean {
	return contentType.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"].includes(extensionOf(name));
}

/**
 * One OCR sidecar call. Same contract as forms-ai's HTTP provider
 * (POST {endpoint}/ocr?languages=&maxPages=, JSON {text, pages}) but with
 * the real content type, so images are not mislabelled as PDF.
 */
async function ocrViaSidecar(
	endpoint: string,
	bytes: Uint8Array,
	contentType: string,
	config: OcrConfig,
): Promise<string | null> {
	const url = `${endpoint}/ocr?languages=${encodeURIComponent(config.languages)}&maxPages=${config.maxPages}`;
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": contentType || "application/octet-stream" },
		body: bytes as BodyInit,
		signal: AbortSignal.timeout(config.timeoutMs),
	}).catch(() => null);
	if (!response?.ok) return null;
	const data = (await response.json().catch(() => null)) as { text?: unknown } | null;
	return typeof data?.text === "string" && data.text.trim() ? data.text : null;
}

async function ocrStep(
	kind: OcrProviderKind,
	bytes: Uint8Array,
	contentType: string,
	config: OcrConfig,
): Promise<string | null> {
	const registered = getOcrProvider(kind);
	if (registered) {
		const result = await registered.extractText(bytes, config).catch(() => null);
		return result?.text.trim() ? result.text : null;
	}
	const endpoint = kind === "paddleocr-rapidocr-onnx" ? config.endpoint : config.tesseractEndpoint;
	if (!endpoint) return null; // profile selected but sidecar not deployed
	return ocrViaSidecar(endpoint, bytes, contentType, config);
}

/**
 * Extracts scannable text from file bytes. PDFs follow the configured OCR
 * chain with the text layer as final fallback; images need an OCR profile;
 * Office/OpenDocument files use the existing binary extractor; plain text
 * decodes directly. Anything else is an explicit skip, never a silent pass.
 */
export async function extractGuardText(
	env: CloudflareEnv,
	input: { bytes: Uint8Array; contentType: string; name: string },
): Promise<GuardTextExtraction> {
	const { bytes, contentType, name } = input;
	if (isTextLike(contentType, name)) {
		return { text: new TextDecoder().decode(bytes.slice(0, GUARD_MAX_SCAN_CHARS * 2)), status: "scanned" };
	}
	const officeKind = OFFICE_KINDS[extensionOf(name)];
	if (officeKind) {
		const extracted = await binaryFileText(officeKind, bytes, GUARD_MAX_SCAN_CHARS).catch(() => null);
		return extracted?.text.trim()
			? { text: extracted.text, status: "office" }
			: { text: null, status: "skipped-unsupported" };
	}

	const config = parseOcrConfig(env as unknown as Record<string, string | undefined>);
	const pdf = contentType === "application/pdf" || extensionOf(name) === "pdf" || isPdfBytes(bytes);
	if (pdf) {
		for (const step of ocrChain(config)) {
			if (step === "text-layer") {
				const extracted = await pdfText(bytes, GUARD_MAX_SCAN_CHARS).catch(() => null);
				if (extracted?.text.trim()) return { text: extracted.text, status: "text-layer" };
			} else {
				const text = await ocrStep(step, bytes, "application/pdf", config);
				if (text) return { text, status: `ocr:${step}` };
			}
		}
		// No text layer and no working OCR profile: a scanned PDF.
		return { text: null, status: "skipped-no-ocr" };
	}
	if (isImage(contentType, name)) {
		for (const step of ocrChain(config)) {
			if (step === "text-layer") continue;
			const text = await ocrStep(step, bytes, contentType || "application/octet-stream", config);
			if (text) return { text, status: `ocr:${step}` };
		}
		return { text: null, status: "skipped-no-ocr" };
	}
	return { text: null, status: "skipped-unsupported" };
}

/** True when an OCR profile is configured (sidecar endpoint or registered provider). */
export function ocrProfileConfigured(env: CloudflareEnv): boolean {
	const config = parseOcrConfig(env as unknown as Record<string, string | undefined>);
	return ocrChain(config).some(
		(step) =>
			step !== "text-layer" &&
			(getOcrProvider(step) !== null ||
				(step === "paddleocr-rapidocr-onnx" ? config.endpoint : config.tesseractEndpoint) !== null),
	);
}
