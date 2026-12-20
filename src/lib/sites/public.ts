import { getCurrentUser } from "@/lib/auth/cookies";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { driveContentDisposition, driveObjectKey } from "@/lib/drive/utils";
import { getRequestLocale } from "@/lib/i18n/server";
import { isQuarantined } from "@/lib/scanning/store";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	normalizePagePath,
	renderSitePageHtml,
	siteContentSecurityPolicy,
	snapshotDriveItemIds,
	snapshotFormIds,
	type SiteSnapshot,
} from "./blocks";
import { appHostFromUrl, normalizeHostHeader } from "./domains";
import { siteText } from "./i18n";
import { canAccessPublishedSite } from "./permissions";
import { getPublishedSnapshot, getSiteBySlug, isServableImageType, type SiteRow } from "./store";

/**
 * Serving a published site. Everything here is fail-closed: module off,
 * unknown slug, unpublished, internal-without-session and unknown page all
 * answer the same plain 404, so the public route leaks neither drafts nor
 * which slugs exist. The document is standalone HTML with no scripts (see
 * blocks.ts) and its own CSP; it never carries the app shell.
 */

export type PublicSiteContext = {
	site: SiteRow;
	snapshot: SiteSnapshot;
	/** "" on a custom domain, "/s/<slug>" on the app host. */
	basePath: string;
	/** Workspace origin for form iframes; "" on the app host itself. */
	appOrigin: string;
	signedIn: boolean;
};

function notFoundHtml(locale: string): Response {
	return new Response(
		`<!DOCTYPE html><html lang="${locale === "cs" ? "cs" : "en"}"><head><meta charset="utf-8"><title>404</title></head>` +
			`<body style="font-family:system-ui,sans-serif;padding:3rem 1rem;text-align:center">` +
			`<h1>404</h1><p>${siteText(locale, "sites.public.notFound")}</p></body></html>`,
		{
			status: 404,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy": siteContentSecurityPolicy(null),
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "no-store",
			},
		},
	);
}

export function siteHtmlHeaders(appOrigin: string, visibility: "internal" | "public"): HeadersInit {
	return {
		"Content-Type": "text/html; charset=utf-8",
		"Content-Security-Policy": siteContentSecurityPolicy(appOrigin || null),
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
		// Internal pages must never sit in a shared cache; public pages may
		// be cached briefly (a re-publish is visible within a minute).
		"Cache-Control": visibility === "public" ? "public, max-age=60" : "private, no-store",
	};
}

/**
 * Resolves slug + visitor into a servable context, or the 404 to send.
 * `viaCustomDomain` comes from the proxy's rewrite header; it only affects
 * link prefixes and the form iframe origin, never access decisions.
 */
export async function loadPublicSite(
	env: CloudflareEnv,
	request: Request,
	slug: string,
): Promise<PublicSiteContext | Response> {
	const locale = await getRequestLocale().catch(() => "en" as const);
	if (!(await isWorkspaceModuleEnabled(env.DB, "sites"))) return notFoundHtml(locale);
	const site = await getSiteBySlug(env.DB, slug).catch(() => null);
	if (!site) return notFoundHtml(locale);
	const snapshot = await getPublishedSnapshot(env.DB, site).catch(() => null);
	if (!snapshot) return notFoundHtml(locale);
	const user = await getCurrentUser(env, request).catch(() => null);
	// The stricter of the site setting and the snapshot wins: switching a
	// live site to internal takes effect immediately, while switching to
	// public only exposes it after the next publish.
	const visibility = site.visibility === "public" && snapshot.visibility === "public" ? "public" : "internal";
	if (!canAccessPublishedSite({ visibility, published: true, signedIn: !!user })) {
		return notFoundHtml(locale);
	}
	const viaCustomDomain = request.headers.get("x-ow-sites-host") === "custom";
	const appOrigin = viaCustomDomain ? (env.APP_URL?.trim().replace(/\/$/, "") ?? "") : "";
	return {
		site,
		snapshot: { ...snapshot, visibility },
		basePath: viaCustomDomain ? "" : `/s/${site.slug}`,
		appOrigin,
		signedIn: !!user,
	};
}

/** Form ids that may be framed right now: Forms module on and form exists. */
export async function embeddableFormIds(env: CloudflareEnv, snapshot: SiteSnapshot): Promise<Set<string>> {
	const wanted = snapshotFormIds(snapshot);
	if (!wanted.size) return wanted;
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) return new Set();
	const ok = new Set<string>();
	for (const formId of wanted) {
		const row = await env.DB.prepare(`SELECT id FROM ep_forms WHERE id = ? LIMIT 1`)
			.bind(formId).first<{ id: string }>().catch(() => null);
		if (row) ok.add(formId);
	}
	return ok;
}

export async function renderPublicSitePage(
	env: CloudflareEnv,
	ctx: PublicSiteContext,
	rawPath: string[] | undefined,
): Promise<Response> {
	const locale = await getRequestLocale().catch(() => "en" as const);
	const path = normalizePagePath((rawPath ?? []).join("/"));
	const page = path === null ? undefined : ctx.snapshot.pages.find((candidate) => candidate.path === path);
	if (!page) return notFoundHtml(locale);
	const html = renderSitePageHtml(ctx.snapshot, page, {
		basePath: ctx.basePath,
		appOrigin: ctx.appOrigin,
		locale,
		embeddableFormIds: await embeddableFormIds(env, ctx.snapshot),
		labels: {
			formUnavailable: siteText(locale, "sites.public.formUnavailable"),
			documentDownload: siteText(locale, "sites.public.documentDownload"),
			calendarEmpty: siteText(locale, "sites.public.calendarEmpty"),
			poweredBy: siteText(locale, "sites.public.poweredBy"),
		},
	});
	return new Response(html, { headers: siteHtmlHeaders(ctx.appOrigin, ctx.snapshot.visibility) });
}

/**
 * Serves a Drive file referenced by the live snapshot. The snapshot is the
 * allowlist: an item id that is not in it (or no longer owned by the site
 * owner, trashed, quarantined, or a scriptable type) answers 404. Images
 * render inline; everything else downloads as an attachment with nosniff
 * and a sandbox CSP, so a published document can never run as a page on
 * this origin.
 */
export async function serveSiteAsset(
	env: CloudflareEnv,
	ctx: PublicSiteContext,
	itemId: string,
): Promise<Response> {
	const locale = await getRequestLocale().catch(() => "en" as const);
	if (!snapshotDriveItemIds(ctx.snapshot).has(itemId)) return notFoundHtml(locale);
	const row = await env.DB.prepare(
		`SELECT id, owner_id, name, r2_key, content_type, size FROM drive_items
		 WHERE id = ? AND owner_id = ? AND kind = 'file' AND trashed_at IS NULL AND upload_id IS NULL LIMIT 1`,
	).bind(itemId, ctx.site.ownerId).first<{
		id: string; owner_id: string; name: string; r2_key: string | null; content_type: string; size: number;
	}>().catch(() => null);
	if (!row) return notFoundHtml(locale);
	if (await isQuarantined(env, row.id)) return notFoundHtml(locale);
	const object = await env.BUCKET.get(row.r2_key ?? driveObjectKey(row.owner_id, row.id)).catch(() => null);
	if (!object) return notFoundHtml(locale);
	const bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
	const inline = isServableImageType(row.content_type);
	return new Response(bytes as BodyInit, {
		headers: {
			"Content-Type": inline ? row.content_type.split(";")[0]!.trim().toLowerCase() : "application/octet-stream",
			"Content-Disposition": driveContentDisposition(row.name, inline),
			"Content-Security-Policy": "default-src 'none'; sandbox",
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
			"Cache-Control": ctx.snapshot.visibility === "public" ? "public, max-age=300" : "private, no-store",
		},
	});
}

/** True when this request arrived on a verified site domain (proxy rewrite). */
export function isCustomDomainRequest(request: Request): boolean {
	return request.headers.get("x-ow-sites-host") === "custom";
}

/** The app host for display purposes, from APP_URL or the request. */
export function requestAppHost(env: CloudflareEnv, request: Request): string {
	return appHostFromUrl(env.APP_URL) ?? normalizeHostHeader(request.headers.get("host"));
}
