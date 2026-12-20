import { getEnv } from "@/lib/cloudflare";
import { loadPublicSite, serveSiteAsset } from "@/lib/sites/public";

type Params = { params: Promise<{ slug: string; itemId: string }> };

/** A Drive file the live snapshot references (image/document blocks only). */
export async function GET(request: Request, { params }: Params) {
	const { slug, itemId } = await params;
	const env = getEnv();
	const ctx = await loadPublicSite(env, request, slug);
	if (ctx instanceof Response) return ctx;
	return serveSiteAsset(env, ctx, itemId);
}

export async function HEAD(request: Request, { params }: Params) {
	const response = await GET(request, { params });
	return new Response(null, { status: response.status, headers: response.headers });
}
