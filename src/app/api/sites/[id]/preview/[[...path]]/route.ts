import { getRequestLocale } from "@/lib/i18n/server";
import { normalizePagePath, renderSitePageHtml } from "@/lib/sites/blocks";
import { siteText } from "@/lib/sites/i18n";
import { embeddableFormIds, siteHtmlHeaders } from "@/lib/sites/public";
import { isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { buildSiteSnapshot } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; path?: string[] }> };

/**
 * Draft preview for site members: renders the unpublished pages with the
 * exact public renderer (same escaping, same CSP), behind the normal
 * module + role gate. Never cached, never reachable anonymously.
 */
export async function GET(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, path: rawPath } = await params;
	const found = await requireSiteRole(ctx, id, "viewer");
	if (found instanceof Response) return found;
	const { site } = found;
	const snapshot = await buildSiteSnapshot(ctx.env.DB, site);
	const path = normalizePagePath((rawPath ?? []).join("/"));
	const page = path === null ? undefined : snapshot.pages.find((candidate) => candidate.path === path);
	const locale = await getRequestLocale().catch(() => "en" as const);
	if (!page) {
		return new Response(siteText(locale, "sites.public.notFound"), {
			status: 404,
			headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
		});
	}
	const html = renderSitePageHtml(snapshot, page, {
		basePath: `/api/sites/${site.id}/preview`,
		appOrigin: "",
		locale,
		embeddableFormIds: await embeddableFormIds(ctx.env, snapshot),
		labels: {
			formUnavailable: siteText(locale, "sites.public.formUnavailable"),
			documentDownload: siteText(locale, "sites.public.documentDownload"),
			calendarEmpty: siteText(locale, "sites.public.calendarEmpty"),
			poweredBy: siteText(locale, "sites.public.poweredBy"),
		},
	});
	return new Response(html, {
		headers: { ...siteHtmlHeaders("", "internal"), "Cache-Control": "private, no-store" },
	});
}
