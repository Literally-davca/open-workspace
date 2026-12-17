import type { OcrWord } from "./pdf-tools";

/**
 * Browser-only rendering helpers: PDF -> images/text via pdf.js and OCR via
 * tesseract.js. Both engines are loaded lazily so the tools page itself stays
 * light, and the OCR engine/language data are served from this instance
 * (/pdf-tools/ocr/, copied at build time) — nothing is fetched from a CDN and
 * the document never leaves the device.
 */

type PdfJs = typeof import("pdfjs-dist");
type PdfDocument = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;

let pdfJsPromise: Promise<PdfJs> | null = null;

async function loadPdfJs(): Promise<PdfJs> {
	if (!pdfJsPromise) {
		pdfJsPromise = (async () => {
			const pdfjs = await import("pdfjs-dist");
			// The worker is bundled next to the page chunk by the build.
			pdfjs.GlobalWorkerOptions.workerSrc = new URL(
				"pdfjs-dist/build/pdf.worker.min.mjs",
				import.meta.url,
			).toString();
			return pdfjs;
		})();
	}
	return pdfJsPromise;
}

async function openPdf(
	bytes: Uint8Array,
	password?: string,
): Promise<{ pdf: PdfDocument; destroy: () => Promise<void> }> {
	const pdfjs = await loadPdfJs();
	// pdf.js takes ownership of the buffer; hand it a copy.
	const task = pdfjs.getDocument({ data: bytes.slice(), password });
	return { pdf: await task.promise, destroy: () => task.destroy() };
}

export async function extractPdfText(bytes: Uint8Array, password?: string): Promise<string> {
	const { pdf, destroy } = await openPdf(bytes, password);
	try {
		const pages: string[] = [];
		for (let index = 1; index <= pdf.numPages; index += 1) {
			const page = await pdf.getPage(index);
			const content = await page.getTextContent();
			let text = "";
			let lastY: number | null = null;
			for (const item of content.items) {
				if (!("str" in item)) continue;
				const y = Math.round(item.transform[5]);
				if (lastY !== null && Math.abs(y - lastY) > 2) text += "\n";
				else if (text && !text.endsWith("\n") && !text.endsWith(" ")) text += " ";
				text += item.str;
				lastY = y;
			}
			pages.push(text.trim());
		}
		return pages.join("\n\n");
	} finally {
		await destroy();
	}
}

export type RenderedPage = { pageNumber: number; blob: Blob; width: number; height: number };

/** Renders pages to PNG/JPEG blobs at the given scale (2 ≈ 144 DPI). */
export async function renderPdfPages(
	bytes: Uint8Array,
	options: {
		password?: string;
		scale?: number;
		format?: "png" | "jpeg";
		quality?: number;
		onProgress?: (done: number, total: number) => void;
	} = {},
): Promise<RenderedPage[]> {
	const { pdf, destroy } = await openPdf(bytes, options.password);
	try {
		const rendered: RenderedPage[] = [];
		for (let index = 1; index <= pdf.numPages; index += 1) {
			const page = await pdf.getPage(index);
			const viewport = page.getViewport({ scale: options.scale ?? 2 });
			const canvas = document.createElement("canvas");
			canvas.width = Math.ceil(viewport.width);
			canvas.height = Math.ceil(viewport.height);
			const context = canvas.getContext("2d");
			if (!context) throw new Error("Canvas is not available in this browser");
			if ((options.format ?? "png") === "jpeg") {
				context.fillStyle = "#ffffff";
				context.fillRect(0, 0, canvas.width, canvas.height);
			}
			await page.render({ canvas, canvasContext: context, viewport }).promise;
			const blob = await new Promise<Blob>((resolve, reject) =>
				canvas.toBlob(
					(result) => (result ? resolve(result) : reject(new Error("Page render failed"))),
					`image/${options.format ?? "png"}`,
					options.quality ?? 0.9,
				),
			);
			rendered.push({ pageNumber: index, blob, width: canvas.width, height: canvas.height });
			options.onProgress?.(index, pdf.numPages);
		}
		return rendered;
	} finally {
		await destroy();
	}
}

export type OcrPageResult = { text: string; words: OcrWord[] };
export type OcrResult = { text: string; pages: OcrPageResult[] };

const OCR_ASSET_BASE = "/pdf-tools/ocr";

/**
 * OCRs every page locally. Word boxes come back in PDF points (top-left
 * origin) so addInvisibleTextLayer can make the result searchable.
 */
export async function ocrPdf(
	bytes: Uint8Array,
	options: {
		password?: string;
		/** Tesseract language codes, e.g. ["ces", "eng"]. */
		languages?: string[];
		onProgress?: (done: number, total: number) => void;
	} = {},
): Promise<OcrResult> {
	const scale = 2.5;
	const rendered = await renderPdfPages(bytes, { password: options.password, scale, format: "png" });
	const { createWorker } = await import("tesseract.js");
	const worker = await createWorker(options.languages ?? ["ces", "eng"], undefined, {
		workerPath: `${OCR_ASSET_BASE}/worker.min.js`,
		corePath: `${OCR_ASSET_BASE}/tesseract-core-simd-lstm.wasm.js`,
		langPath: OCR_ASSET_BASE,
		gzip: true,
		// Load the worker straight from this origin instead of a blob: URL,
		// so the page CSP only needs 'wasm-unsafe-eval' (see headers.ts).
		workerBlobURL: false,
	});
	try {
		const pages: OcrPageResult[] = [];
		for (const [index, page] of rendered.entries()) {
			const { data } = await worker.recognize(page.blob, {}, { blocks: true });
			const words: OcrWord[] = [];
			for (const block of data.blocks ?? []) {
				for (const paragraph of block.paragraphs) {
					for (const line of paragraph.lines) {
						for (const word of line.words) {
							words.push({
								text: word.text,
								x: word.bbox.x0 / scale,
								y: word.bbox.y0 / scale,
								width: (word.bbox.x1 - word.bbox.x0) / scale,
								height: (word.bbox.y1 - word.bbox.y0) / scale,
							});
						}
					}
				}
			}
			pages.push({ text: data.text.trim(), words });
			options.onProgress?.(index + 1, rendered.length);
		}
		return { text: pages.map((page) => page.text).join("\n\n"), pages };
	} finally {
		await worker.terminate();
	}
}
