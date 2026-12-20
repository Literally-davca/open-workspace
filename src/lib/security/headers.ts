// Dev tooling (HMR, source maps) evaluates strings; production never needs to.
const scriptEval = process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'";

const policy = (uploadSources: string[]) => [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline'${scriptEval} https://challenges.cloudflare.com`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	"font-src 'self' data:",
	["connect-src 'self' ws: wss: https://challenges.cloudflare.com", ...uploadSources].join(" "),
	// 'self' lets the Drive preview show PDFs and text files in an iframe.
	"frame-src 'self' https://challenges.cloudflare.com",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	"upgrade-insecure-requests",
].join("; ");

/**
 * The guest page of a call (`/calls/<id>`). Cloudflare's call widget talks to Cloudflare's own hosts and needs
 * the camera, microphone and screen sharing, so this one path loosens connect, media and worker sources and the
 * device permissions. It runs only our own scripts, and everything else stays as strict as on other pages.
 */
const meetingPolicy = () => [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline'${scriptEval}`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	"font-src 'self' data: https:",
	"media-src 'self' blob: data: https:",
	"connect-src 'self' https: wss: ws:",
	"worker-src 'self' blob:",
	"frame-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	"upgrade-insecure-requests",
].join("; ");

/**
 * The Craft WebAssembly editors (`/craft-bundles/<app>/…`, static Trunk bundles in an iframe).
 * Compiling WebAssembly needs 'wasm-unsafe-eval' — without it Chrome refuses
 * WebAssembly.instantiate and the editor hangs on its loading screen forever. The relaxation is
 * scoped to the bundle path only; the rest of the app keeps the strict policy. Workers (the
 * PdfCraft OCR worker) and blob/data URLs are allowed for the same reason.
 */
const craftPolicy = () => [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${scriptEval}`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data: blob:",
	"media-src 'self' blob: data:",
	"connect-src 'self' blob: data:",
	"worker-src 'self' blob:",
	"frame-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	"upgrade-insecure-requests",
].join("; ");

/** Where the Craft WASM bundles live; `next.config.ts` gives them the relaxed policy above. */
export const CRAFT_BUNDLE_PREFIX = "/craft-bundles";

export function getCraftBundleHeaders() {
	return getSecurityHeaders().map((header) => {
		if (header.key === "Content-Security-Policy") return { ...header, value: craftPolicy() };
		return header;
	});
}

/**
 * The PDF tools page (`/drive/pdf-tools`) and its OCR assets (`/pdf-tools/ocr/…`).
 * OCR runs tesseract.js locally: compiling its WebAssembly core needs
 * 'wasm-unsafe-eval', and pdf.js/tesseract run in same-origin workers. Everything
 * else stays as strict as on other pages; no document leaves the device.
 */
const pdfToolsPolicy = (uploadSources: string[]) => [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${scriptEval} https://challenges.cloudflare.com`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	"font-src 'self' data:",
	["connect-src 'self' ws: wss: https://challenges.cloudflare.com", ...uploadSources].join(" "),
	"worker-src 'self' blob:",
	"frame-src 'self' https://challenges.cloudflare.com",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	"upgrade-insecure-requests",
].join("; ");

/** The PDF tools page and the OCR assets it loads; see pdfToolsPolicy. */
export const PDF_TOOLS_PATH = "/drive/pdf-tools";
export const PDF_TOOLS_ASSET_PREFIX = "/pdf-tools";

export function getPdfToolsHeaders(uploadSources: string[] = []) {
	return getSecurityHeaders(uploadSources).map((header) =>
		header.key === "Content-Security-Policy" ? { ...header, value: pdfToolsPolicy(uploadSources) } : header,
	);
}

/**
 * The Drive page (`/drive`, where the convert dialog lives) and the FFmpeg
 * engine assets (`/convert/ffmpeg/…`). Audio/video conversion runs the
 * single-thread FFmpeg WebAssembly core in a same-origin worker: compiling
 * it needs 'wasm-unsafe-eval' and an explicit worker-src (the main policy
 * has neither, so Chrome would refuse WebAssembly.instantiate). The worker
 * script itself also needs this policy, hence the asset prefix. No
 * COOP/COEP: the single-thread core uses no SharedArrayBuffer. Everything
 * else stays as strict as on other pages; no file leaves the device.
 */
const driveConvertPolicy = (uploadSources: string[]) => [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${scriptEval} https://challenges.cloudflare.com`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https:",
	"font-src 'self' data:",
	["connect-src 'self' ws: wss: https://challenges.cloudflare.com", ...uploadSources].join(" "),
	"worker-src 'self' blob:",
	"frame-src 'self' https://challenges.cloudflare.com",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'self'",
	"upgrade-insecure-requests",
].join("; ");

/** The Drive page and the FFmpeg assets its convert dialog loads; see driveConvertPolicy. */
export const DRIVE_PATH = "/drive";
export const CONVERT_ASSET_PREFIX = "/convert";

export function getDriveConvertHeaders(uploadSources: string[] = []) {
	return getSecurityHeaders(uploadSources).map((header) =>
		header.key === "Content-Security-Policy" ? { ...header, value: driveConvertPolicy(uploadSources) } : header,
	);
}

/** Where guest pages live (`/calls/<id>`); `next.config.ts` gives them these headers and every other path, `/calls` itself included, the usual ones. */
export const GUEST_CALL_PREFIX = "/calls";

export function getGuestCallHeaders() {
	return getSecurityHeaders().map((header) => {
		if (header.key === "Content-Security-Policy") return { ...header, value: meetingPolicy() };
		if (header.key === "Permissions-Policy") return { ...header, value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()" };
		return header;
	});
}

/** `uploadSources`: where the browser may also send large uploads (Vercel only; see next.config.ts). */
export function getSecurityHeaders(uploadSources: string[] = []) {
	return [
		{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex" },
		{ key: "Content-Security-Policy", value: policy(uploadSources) },
		{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
		{ key: "X-Content-Type-Options", value: "nosniff" },
		{ key: "X-Frame-Options", value: "SAMEORIGIN" },
		// No window the app opens or that opens the app keeps a reference to it.
		{ key: "Cross-Origin-Opener-Policy", value: "same-origin" },
		{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
		{
			key: "Permissions-Policy",
			value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
		},
	];
}

/** Where published OpenSites live on the app host; the route handler sets its own CSP (lib/sites/public.ts). */
export const SITES_PUBLIC_PREFIX = "/s";

/** Public OpenForms responder pages; OpenSites embeds them in an iframe. */
export const PUBLIC_FORM_PREFIX = "/f";

/**
 * Headers for a public form page. `frameAncestors` lists the verified
 * OpenSites custom domains allowed to embed the form (the proxy resolves
 * them per request); with none, framing stays same-origin only. X-Frame-Options
 * cannot express an allowlist, so it is dropped when domains are allowed and
 * CSP frame-ancestors is the control.
 */
export function getPublicFormHeaders(frameAncestors: string[] = []) {
	const ancestors = ["'self'", ...frameAncestors.map((domain) => `https://${domain}`)].join(" ");
	return getSecurityHeaders()
		.filter((header) => frameAncestors.length === 0 || header.key !== "X-Frame-Options")
		.map((header) =>
			header.key === "Content-Security-Policy"
				? { ...header, value: policy([]).replace("frame-ancestors 'self'", `frame-ancestors ${ancestors}`) }
				: header,
		);
}
