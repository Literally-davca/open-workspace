import { serveSiteAsset } from "@/lib/sites/public";
import { isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { buildSiteSnapshot } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; itemId: string }> };

/** Draft counterpart of the public asset route, for site members only. */
export async function GET(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, itemId } = await params;
	const found = await requireSiteRole(ctx, id, "viewer");
	if (found instanceof Response) return found;
	const { site } = found;
	const snapshot = await buildSiteSnapshot(ctx.env.DB, site);
	return serveSiteAsset(
		ctx.env,
		{ site, snapshot: { ...snapshot, visibility: "internal" }, basePath: "", appOrigin: "", signedIn: true },
		itemId,
	);
}
