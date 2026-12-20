import { getEnv } from "@/lib/cloudflare";
import { loadPublicSite, renderPublicSitePage } from "@/lib/sites/public";

type Params = { params: Promise<{ slug: string; path?: string[] }> };

/**
 * A published OpenSite, on the app host (/s/<slug>/…) and — via the proxy
 * rewrite — on its verified custom domain. Standalone HTML, no app shell,
 * no scripts; see lib/sites/public.ts for the fail-closed access rules.
 */
export async function GET(request: Request, { params }: Params) {
	const { slug, path } = await params;
	const env = getEnv();
	const ctx = await loadPublicSite(env, request, slug);
	if (ctx instanceof Response) return ctx;
	return renderPublicSitePage(env, ctx, path);
}

export async function HEAD(request: Request, { params }: Params) {
	const response = await GET(request, { params });
	return new Response(null, { status: response.status, headers: response.headers });
}
