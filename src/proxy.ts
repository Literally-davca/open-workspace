import { NextResponse, type NextRequest } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { isAppHost, isForeignHost, normalizeHostHeader } from "@/lib/sites/domains";
import { listVerifiedSiteDomains, resolveSiteSlugForDomain } from "@/lib/sites/store";
import { getPublicFormHeaders, PUBLIC_FORM_PREFIX } from "@/lib/security/headers";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess, listModuleAccessGrants, moduleIdForApiPath } from "@/lib/workspace/module-access";
import { getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";

/**
 * Host routing for OpenSites custom domains.
 *
 * - The app host (APP_URL host, localhost, IP literals, single-label LAN /
 *   Tailscale names) always serves the workspace; site domains can never
 *   claim it (enforced again when a domain is added).
 * - A verified site domain rewrites every GET/HEAD to the published site
 *   (/s/<slug>/…), so the signed-in application, its APIs and login are
 *   unreachable on that host — only the standalone published pages and
 *   their assets exist there. Other methods get 405.
 * - Any other host, when APP_URL is configured so we can tell it apart
 *   from the app, gets a plain 404 instead of the application. Without
 *   APP_URL an unknown host falls through to the app (we cannot tell an
 *   alternate app address from a site domain) — set APP_URL in production.
 *
 * The x-ow-sites-host header marks a rewrite for link generation; inbound
 * copies are stripped so a client cannot spoof it on the app host.
 */
export async function proxy(request: NextRequest) {
	const host = normalizeHostHeader(request.headers.get("host"));
	let appUrl: string | undefined;
	try {
		appUrl = getEnv().APP_URL;
	} catch {
		appUrl = process.env.APP_URL;
	}
	if (isAppHost(host, appUrl)) {
		// Central access-matrix gate for ordinary modules without their own
		// http guard. Only explicit grants restrict them (default write), so
		// with no grant for the module this costs one cached grants lookup
		// and no session query. No session cookie (public/API-key traffic)
		// passes through to the route's own auth.
		const apiModule = request.nextUrl.pathname.startsWith("/api/")
			? moduleIdForApiPath(request.nextUrl.pathname, request.nextUrl.searchParams)
			: null;
		if (apiModule) {
			try {
				const env = getEnv();
				const grants = await listModuleAccessGrants(env.DB);
				if (grants.some((g) => g.moduleId === apiModule)) {
					const cookie = request.headers.get("cookie") ?? "";
					const token = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(cookie)?.[1];
					if (token) {
						const user = await getUserFromSession(env, decodeURIComponent(token));
						if (user && !user.disabled && !user.deletedAt) {
							const check = await checkModuleAccess(env.DB, user, apiModule, request);
							if (!check.allowed) {
								return NextResponse.json(
									{ error: "Module access denied", module: apiModule, required: check.required },
									{ status: 403, headers: { "Cache-Control": "no-store" } },
								);
							}
						}
					}
				}
			} catch {
				// Fail open to the route's own auth on infrastructure errors;
				// the module-enabled gate in each route still applies.
			}
		}
		const requestHeaders = new Headers(request.headers);
		requestHeaders.delete("x-ow-sites-host");
		const response = NextResponse.next({ request: { headers: requestHeaders } });
		// A public form may be embedded by a published site on its verified
		// custom domain; allow exactly those domains to frame it.
		if (request.nextUrl.pathname.startsWith(`${PUBLIC_FORM_PREFIX}/`)) {
			let domains: string[] = [];
			try {
				const env = getEnv();
				if (await isWorkspaceModuleEnabled(env.DB, "sites")) {
					domains = await listVerifiedSiteDomains(env.DB);
				}
			} catch {
				domains = [];
			}
			for (const header of getPublicFormHeaders(domains)) response.headers.set(header.key, header.value);
			if (domains.length) response.headers.delete("X-Frame-Options");
		}
		return response;
	}

	let slug: string | null = null;
	try {
		const env = getEnv();
		if (await isWorkspaceModuleEnabled(env.DB, "sites")) {
			slug = await resolveSiteSlugForDomain(env.DB, host);
		}
	} catch {
		slug = null;
	}
	if (!slug) {
		if (isForeignHost(host, appUrl)) {
			return new Response("Not found", {
				status: 404,
				headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
			});
		}
		return NextResponse.next();
	}
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed", {
			status: 405,
			headers: { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" },
		});
	}
	const url = request.nextUrl.clone();
	url.pathname = `/s/${slug}${url.pathname === "/" ? "" : url.pathname}`;
	url.search = "";
	const headers = new Headers(request.headers);
	headers.set("x-ow-sites-host", "custom");
	return NextResponse.rewrite(url, { request: { headers } });
}

export const config = {
	// Every path: on a site domain even /api/… and /login must rewrite into
	// the site (and 404 there), never reach the application.
	matcher: "/:path*",
};
