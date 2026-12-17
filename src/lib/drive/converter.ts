export const CONVERTIBLE_INPUT_EXTENSIONS = new Set([
	"doc", "docx", "odt", "rtf", "txt", "md", "html", "htm",
	"xls", "xlsx", "ods", "csv",
	"ppt", "pptx", "odp",
	// Native .open* formats whose bytes a converter already understands:
	// .opendocs is editor HTML, .openslides is a PPTX zip. .opensheets is
	// workbook JSON, so it exports to .xlsx in Drive instead of converting.
	"opendocs", "epdoc", "openslides", "epslides",
]);

/**
 * Output formats the convert route accepts. `pdf` is what Gotenberg's
 * LibreOffice route produces natively; the rest are requested through the
 * LibreOffice `convertTo` form field. Note: Gotenberg 8 (the deployed
 * `gotenberg/gotenberg:8` image) documents its LibreOffice route as
 * PDF-only and has no `convertTo` field, so against that image a non-PDF
 * target fails with an explicit error (see the %PDF guard below) instead of
 * silently returning a PDF under a .docx name. A Gotenberg-compatible
 * backend that honours `convertTo` works without further changes, and the
 * common document/data targets are also offered locally in the browser.
 */
export type TargetConvertFormat =
	| "pdf" | "docx" | "odt" | "xlsx" | "ods" | "pptx" | "odp" | "txt" | "html";

export const CONVERT_TARGET_FORMATS: readonly TargetConvertFormat[] = [
	"pdf", "docx", "odt", "xlsx", "ods", "pptx", "odp", "txt", "html",
];

export const CONVERT_TARGET_MIME: Record<TargetConvertFormat, string> = {
	pdf: "application/pdf",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	odt: "application/vnd.oasis.opendocument.text",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ods: "application/vnd.oasis.opendocument.spreadsheet",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	odp: "application/vnd.oasis.opendocument.presentation",
	txt: "text/plain; charset=utf-8",
	html: "text/html; charset=utf-8",
};

const WRITER_INPUTS = new Set(["doc", "docx", "odt", "rtf", "txt", "md", "html", "htm", "opendocs", "epdoc"]);
const SPREADSHEET_INPUTS = new Set(["xls", "xlsx", "ods", "csv"]);
const PRESENTATION_INPUTS = new Set(["ppt", "pptx", "odp", "openslides", "epslides"]);

/** Targets that make sense for an input extension (same-format excluded). */
export function allowedConvertTargets(inputExtension: string): TargetConvertFormat[] {
	const ext = inputExtension.toLowerCase();
	const family: TargetConvertFormat[] = WRITER_INPUTS.has(ext)
		? ["pdf", "docx", "odt", "txt", "html"]
		: SPREADSHEET_INPUTS.has(ext)
			? ["pdf", "xlsx", "ods", "txt", "html"]
			: PRESENTATION_INPUTS.has(ext)
				? ["pdf", "pptx", "odp", "txt", "html"]
				: [];
	return family.filter((target) => target !== ext && !(ext === "htm" && target === "html"));
}

export function parseConvertTarget(value: unknown): TargetConvertFormat | null {
	if (typeof value !== "string") return null;
	const normalized = value.trim().toLowerCase().replace(/^\./, "");
	return (CONVERT_TARGET_FORMATS as readonly string[]).includes(normalized)
		? (normalized as TargetConvertFormat)
		: null;
}

export const MAX_CONVERT_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB

export function getGotenbergUrl(env?: CloudflareEnv): string | null {
	const raw = (env as unknown as Record<string, unknown> | undefined)?.GOTENBERG_URL ?? process.env.GOTENBERG_URL;
	if (typeof raw !== "string" || !raw.trim()) return null;
	return raw.trim().replace(/\/+$/, "");
}

export function sanitizeConvertFilename(filename: string): string {
	const base = filename.split(/[/\\]/).pop() ?? "document";
	const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 140);
	return cleaned || "document";
}

export function getFileExtension(filename: string): string {
	const idx = filename.lastIndexOf(".");
	if (idx === -1) return "";
	return filename.slice(idx + 1).toLowerCase();
}

export async function checkGotenbergHealth(env?: CloudflareEnv): Promise<{ ok: boolean; url: string | null; detail: string }> {
	const url = getGotenbergUrl(env);
	if (!url) {
		return { ok: false, url: null, detail: "GOTENBERG_URL is not configured." };
	}
	try {
		const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) });
		if (!res.ok) {
			return { ok: false, url, detail: `Gotenberg health endpoint returned HTTP ${res.status}.` };
		}
		return { ok: true, url, detail: `Gotenberg converter reachable at ${url}.` };
	} catch (error) {
		return {
			ok: false,
			url,
			detail: `Could not reach Gotenberg at ${url}: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

/**
 * Converts an office/document file via Gotenberg. PDF goes through the
 * Chromium route for HTML input and the LibreOffice route
 * (`/forms/libreoffice/convert`) for everything else; other targets are
 * requested from LibreOffice with the `convertTo` form field. LibreOffice
 * only runs during the 1-3s conversion, keeping idle server memory around
 * ~40-60 MB instead of OnlyOffice's ~1.8 GB.
 */
export async function convertDocumentWithGotenberg(
	env: CloudflareEnv | undefined,
	input: { filename: string; content: ArrayBuffer; mimeType?: string; target?: TargetConvertFormat },
): Promise<{ filename: string; contentType: string; bytes: ArrayBuffer }> {
	const url = getGotenbergUrl(env);
	if (!url) {
		throw new Error("Document converter is not configured (missing GOTENBERG_URL)");
	}

	const safeName = sanitizeConvertFilename(input.filename);
	const ext = getFileExtension(safeName);
	if (!CONVERTIBLE_INPUT_EXTENSIONS.has(ext)) {
		throw new Error(`Unsupported input format ".${ext || "unknown"}"`);
	}
	if (input.content.byteLength > MAX_CONVERT_FILE_BYTES) {
		throw new Error("File exceeds the 25 MB conversion limit");
	}
	const target = input.target ?? "pdf";
	if (!allowedConvertTargets(ext).includes(target)) {
		throw new Error(`Cannot convert ".${ext}" to "${target}"`);
	}

	const form = new FormData();
	const isHtml = ext === "html" || ext === "htm" || ext === "opendocs" || ext === "epdoc";
	// Gotenberg/LibreOffice key off the extension, so native files are sent
	// under the name of the format their bytes already are.
	const sentName = isHtml
		? safeName.replace(/\.(opendocs|epdoc)$/i, ".html")
		: safeName.replace(/\.(openslides|epslides)$/i, ".pptx");
	// Chromium renders HTML to PDF; every other target goes through LibreOffice.
	const useChromium = isHtml && target === "pdf";
	const blob = new Blob([input.content], { type: input.mimeType || (isHtml ? "text/html; charset=utf-8" : "application/octet-stream") });
	// Gotenberg's Chromium HTML route requires the entry file to be named index.html.
	form.append("files", blob, useChromium ? "index.html" : sentName);
	if (target !== "pdf") form.append("convertTo", target);

	const endpoint = useChromium ? `${url}/forms/chromium/convert/html` : `${url}/forms/libreoffice/convert`;
	const res = await fetch(endpoint, {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(55_000),
	});

	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Gotenberg conversion failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
	}

	const bytes = await res.arrayBuffer();
	if (target !== "pdf") {
		// Gotenberg's LibreOffice route is PDF-only in v8: if it ignored
		// convertTo and returned a PDF, say so instead of misnaming the file.
		const head = new TextDecoder("latin1").decode(bytes.slice(0, 5));
		const contentType = res.headers.get("content-type") ?? "";
		if (head.startsWith("%PDF") || contentType.includes("application/pdf")) {
			throw new Error(
				`Server converter returned PDF instead of ${target.toUpperCase()}: the configured Gotenberg LibreOffice route only converts to PDF (no convertTo support). Convert locally in Drive or upgrade the converter.`,
			);
		}
	}

	const stem = safeName.includes(".") ? safeName.slice(0, safeName.lastIndexOf(".")) : safeName;
	return {
		filename: `${stem}.${target}`,
		contentType: CONVERT_TARGET_MIME[target],
		bytes,
	};
}
