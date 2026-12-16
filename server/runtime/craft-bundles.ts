import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { getCraftBundleHeaders } from "../../src/lib/security/headers.ts";

/**
 * Serves the Craft WebAssembly bundles (`/craft-bundles/<app>/…`) before Next.
 *
 * The bundles are huge (a single .wasm is 30–115 MB) and Next serves `public/` files
 * uncompressed, so an editor appeared to never start while the browser pulled 100+ MB.
 * `scripts/fetch-craft-wasm.mjs` precompresses .wasm/.js assets to `.gz` siblings at image
 * build time; here we hand those out with Content-Encoding: gzip (~3x smaller) and long-lived
 * caching for the content-hashed asset names. index.html stays revalidated so a new bundle
 * version is picked up immediately.
 */

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".wasm": "application/wasm",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".ico": "image/x-icon",
	".png": "image/png",
	".jpg": "image/jpeg",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".txt": "text/plain; charset=utf-8",
};

export function isCraftBundlePath(pathname: string): boolean {
	return pathname === "/craft-bundles" || pathname.startsWith("/craft-bundles/");
}

/** Resolve a bundle URL path to a file inside `root`, or null when it escapes the root. */
export function resolveCraftBundleFile(root: string, pathname: string): string | null {
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	const relative = decoded.replace(/^\/craft-bundles\/?/, "");
	if (!relative || relative.includes("\0")) return null;
	const file = resolve(join(root, relative));
	const base = resolve(root);
	if (file !== base && !file.startsWith(base + sep)) return null;
	return file;
}

export function craftBundleCacheControl(pathname: string): string {
	// Trunk asset names carry a content hash; index.html is the entry point and must revalidate.
	if (pathname.endsWith("/index.html") || pathname.endsWith(".html")) return "no-cache";
	return "public, max-age=31536000, immutable";
}

export function handleCraftBundleRequest(
	request: IncomingMessage,
	response: ServerResponse,
	pathname: string,
	root = join(process.cwd(), "public", "craft-bundles"),
): boolean {
	if (request.method !== "GET" && request.method !== "HEAD") return false;
	const file = resolveCraftBundleFile(root, pathname);
	if (!file || !existsSync(file) || !statSync(file).isFile()) return false;

	const acceptEncoding = String(request.headers["accept-encoding"] ?? "");
	const gzFile = `${file}.gz`;
	const useGzip = /\bgzip\b/.test(acceptEncoding) && existsSync(gzFile);
	const served = useGzip ? gzFile : file;
	const size = statSync(served).size;

	// Served before Next, so the Craft CSP (with 'wasm-unsafe-eval') must be set here too.
	const securityHeaders = Object.fromEntries(getCraftBundleHeaders().map((h) => [h.key, h.value]));
	response.writeHead(200, {
		...securityHeaders,
		"Content-Type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
		"Content-Length": String(size),
		"Cache-Control": craftBundleCacheControl(pathname),
		Vary: "Accept-Encoding",
		...(useGzip ? { "Content-Encoding": "gzip" } : {}),
	});
	if (request.method === "HEAD") {
		response.end();
		return true;
	}
	createReadStream(served).pipe(response);
	return true;
}
