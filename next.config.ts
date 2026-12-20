import type { NextConfig } from "next";

import { CONVERT_ASSET_PREFIX, CRAFT_BUNDLE_PREFIX, DRIVE_PATH, getCraftBundleHeaders, getDriveConvertHeaders, getGuestCallHeaders, getPdfToolsHeaders, getPublicFormHeaders, getSecurityHeaders, GUEST_CALL_PREFIX, PDF_TOOLS_ASSET_PREFIX, PDF_TOOLS_PATH, PUBLIC_FORM_PREFIX, SITES_PUBLIC_PREFIX } from "./src/lib/security/headers";

// This file ships in the Docker image next to headers.ts only, so it must not import anything else.

// "node" (self-hosted), "vercel", or undefined (Cloudflare, built by vinext). Vercel sets VERCEL on its builders.
const runtime = process.env.MAILFLARE_RUNTIME || (process.env.VERCEL ? "vercel" : undefined);
const isVercel = runtime === "vercel";

/**
 * On Vercel the browser PUTs large uploads straight to storage, which the content security policy must allow:
 * the configured S3 or Backblaze bucket, and the Vercel Blob API. Read at build time, like the variables
 * themselves, which need a redeploy to change.
 */
function uploadSources(env = process.env): string[] {
	const sources = ["https://vercel.com/api/blob/"];
	const region = env.S3_REGION || env.AWS_REGION || env.AWS_DEFAULT_REGION;
	if (env.S3_BUCKET && region) sources.push(`https://${env.S3_BUCKET.trim()}.s3.${region.trim()}.amazonaws.com`);
	const endpoint = env.B2_ENDPOINT?.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
	if (env.B2_BUCKET && endpoint) sources.push(`https://${env.B2_BUCKET.trim()}.${endpoint}`);
	return sources;
}

const nextConfig: NextConfig = {
	distDir: runtime === "node" ? ".next-node" : undefined,
	turbopack: {
		root: import.meta.dirname,
		resolveAlias: runtime === "node"
			? { "cloudflare:workers": "./server/runtime/cloudflare-workers.ts" }
			: isVercel
				? { "cloudflare:workers": "./server/runtime/cloudflare-workers-vercel.ts" }
				: {},
	},
	allowedDevOrigins: ['mail.dev'],
	// Dynamic pages must not be reused from the client router cache: workspace pages fetch their own data on mount,
	// so a cached payload restored stale lists (a just-created document missing for up to five minutes). Static
	// payloads may still be reused.
	experimental: { serverActions: { bodySizeLimit: "100mb" }, staleTimes: { dynamic: 0, static: 300 } },
	typescript: {
    // !! WARN !!
    // Dangerously allow production builds to successfully complete
    // even if your project has type errors.
    ignoreBuildErrors: true,
	  },
	// Native and server-only packages used by the self-hosted runtime; never bundle them.
	serverExternalPackages: ["better-sqlite3", "smtp-server", "ws"],
	env: {
		// Read by browser code: no WebSocket on Vercel, and large uploads go straight to object storage.
		NEXT_PUBLIC_MAILFLARE_REALTIME: isVercel ? "poll" : "",
		NEXT_PUBLIC_MAILFLARE_UPLOADS: isVercel ? "storage" : "",
		...(isVercel ? { MAILFLARE_RUNTIME: "vercel" } : {}),
	},
	async headers() {
		return [
			{
				// Every path but the guest pages of calls (/calls/<id>), the Craft WASM bundles,
				// published OpenSites (/s/…, own CSP from the route handler) and public forms
				// (/f/…, frame-ancestors set by the proxy for verified site domains).
				source: `/:path((?!${GUEST_CALL_PREFIX.slice(1)}/|${CRAFT_BUNDLE_PREFIX.slice(1)}/|${SITES_PUBLIC_PREFIX.slice(1)}/|${PUBLIC_FORM_PREFIX.slice(1)}/).*)`,
				headers: getSecurityHeaders(isVercel ? uploadSources() : []),
			},
			{ source: `${GUEST_CALL_PREFIX}/:id`, headers: getGuestCallHeaders() },
			// Fallback when the proxy does not run; it overrides frame-ancestors per request.
			{ source: `${PUBLIC_FORM_PREFIX}/:path*`, headers: getPublicFormHeaders() },
			// Craft editors compile WebAssembly; they need 'wasm-unsafe-eval' (see headers.ts).
			{ source: `${CRAFT_BUNDLE_PREFIX}/:path*`, headers: getCraftBundleHeaders() },
			// PDF tools OCR compiles WebAssembly locally; scoped relaxation (see headers.ts).
			{ source: PDF_TOOLS_PATH, headers: getPdfToolsHeaders(isVercel ? uploadSources() : []) },
			{ source: `${PDF_TOOLS_ASSET_PREFIX}/:path*`, headers: getPdfToolsHeaders(isVercel ? uploadSources() : []) },
			// Drive convert dialog runs FFmpeg WASM locally; scoped relaxation (see headers.ts).
			{ source: DRIVE_PATH, headers: getDriveConvertHeaders(isVercel ? uploadSources() : []) },
			{ source: `${CONVERT_ASSET_PREFIX}/:path*`, headers: getDriveConvertHeaders(isVercel ? uploadSources() : []) },
			// Aggressive immutable caching for static app & plugin icons
			{
				source: "/icons/:path*",
				headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
			},
			{
				source: "/app-icons/:path*",
				headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
			},
		];
	},
};

if (isVercel) {
	// DAV collection URLs end in a slash; a redirect would break PROPFIND clients.
	nextConfig.skipTrailingSlashRedirect = true;
	nextConfig.rewrites = async () => ({
		beforeFiles: [
			// An mta-sts.<domain> host serves the policy file and nothing else of the app (guardMtaStsHost elsewhere).
			{
				source: "/:path((?!\\.well-known/mta-sts\\.txt$).*)",
				has: [{ type: "host" as const, value: "mta-sts\\..*" }],
				destination: "/api/internal/not-found",
			},
			// CalDAV/CardDAV use PROPFIND and REPORT, which only a Pages Router API route receives.
			{ source: "/dav", destination: "/api/internal/dav?__dav=/dav" },
			{ source: "/dav/:path*", destination: "/api/internal/dav?__dav=/dav/:path*" },
			{ source: "/.well-known/:service(caldav|carddav)", destination: "/api/internal/dav?__dav=/.well-known/:service" },
		],
		afterFiles: [],
		fallback: [],
	});
}

// `*.dev.tsx` files are routes only outside production builds (the design system gallery). In production the
// extension is not registered, so `page.dev.tsx` is not a page and never enters the bundle.
export default function config(phase: string): NextConfig {
	if (phase !== "phase-development-server") return nextConfig;
	return { ...nextConfig, pageExtensions: ["dev.tsx", "tsx", "ts", "jsx", "js"] };
}
