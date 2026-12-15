export const CONVERTIBLE_INPUT_EXTENSIONS = new Set([
	"doc", "docx", "odt", "rtf", "txt", "md", "html", "htm",
	"xls", "xlsx", "ods", "csv",
	"ppt", "pptx", "odp",
]);

export type TargetConvertFormat = "pdf";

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
 * Converts an office/document file to PDF via Gotenberg's LibreOffice route
 * (`/forms/libreoffice/convert`). LibreOffice only runs during the 1-3s conversion,
 * keeping idle server memory around ~40-60 MB instead of OnlyOffice's ~1.8 GB.
 */
export async function convertDocumentWithGotenberg(
	env: CloudflareEnv | undefined,
	input: { filename: string; content: ArrayBuffer; mimeType?: string },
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

	const form = new FormData();
	const isHtml = ext === "html" || ext === "htm";
	const blob = new Blob([input.content], { type: input.mimeType || (isHtml ? "text/html; charset=utf-8" : "application/octet-stream") });
	// Gotenberg's Chromium HTML route requires the entry file to be named index.html.
	form.append("files", blob, isHtml ? "index.html" : safeName);

	const endpoint = isHtml ? `${url}/forms/chromium/convert/html` : `${url}/forms/libreoffice/convert`;
	const res = await fetch(endpoint, {
		method: "POST",
		body: form,
		signal: AbortSignal.timeout(55_000),
	});

	if (!res.ok) {
		const text = await res.text().catch(() => "");
		throw new Error(`Gotenberg conversion failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
	}

	const stem = safeName.includes(".") ? safeName.slice(0, safeName.lastIndexOf(".")) : safeName;
	return {
		filename: `${stem}.pdf`,
		contentType: "application/pdf",
		bytes: await res.arrayBuffer(),
	};
}
