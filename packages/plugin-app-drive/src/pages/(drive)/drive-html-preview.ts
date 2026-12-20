/**
 * Safe HTML preview helpers.
 *
 * A stored .html file is untrusted markup. It is never served inline on the
 * app origin (the content route keeps sending it as an opaque download);
 * the preview fetches the bytes, wraps them with a deny-by-default CSP and
 * renders them in an iframe with `sandbox=""` — no scripts, no forms, no
 * popups, no top navigation and an opaque origin. The CSP additionally
 * blocks every external subresource (images, styles, fonts, frames), so a
 * preview cannot phone home; only inline styles and data: images render.
 */

export const HTML_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

export const HTML_PREVIEW_CSP =
	"default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";

export function isHtmlPreviewFile(name: string, contentType: string): boolean {
	const essence = contentType.split(";", 1)[0].trim().toLowerCase();
	return essence === "text/html" || essence === "application/xhtml+xml" || /\.html?$/i.test(name.trim());
}

/**
 * Wraps untrusted HTML for the sandboxed preview iframe. Strips the two
 * constructs that could navigate the frame or rebase relative URLs
 * (<meta http-equiv="refresh">, <base>) and puts our CSP meta first in
 * <head> so it governs everything after it. Scripts stay in the markup but
 * can never run: sandbox="" without allow-scripts disables them, and the
 * CSP has no script-src allowance either.
 */
export function buildSandboxedHtmlDocument(raw: string): string {
	const cleaned = raw
		.replace(/<base\b[^>]*>/gi, "")
		.replace(/<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh\b)[^>]*>/gi, "");
	const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`;
	const headOpen = /<head\b[^>]*>/i.exec(cleaned);
	if (headOpen) {
		const at = headOpen.index + headOpen[0].length;
		return `${cleaned.slice(0, at)}${cspMeta}${cleaned.slice(at)}`;
	}
	const htmlOpen = /<html\b[^>]*>/i.exec(cleaned);
	if (htmlOpen) {
		const at = htmlOpen.index + htmlOpen[0].length;
		return `${cleaned.slice(0, at)}<head>${cspMeta}</head>${cleaned.slice(at)}`;
	}
	return `<!doctype html><html><head>${cspMeta}</head><body>${cleaned}</body></html>`;
}
