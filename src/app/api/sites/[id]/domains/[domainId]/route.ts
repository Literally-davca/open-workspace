import { NextResponse } from "next/server";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, invalidateDomainCache } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; domainId: string }> };

export async function DELETE(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, domainId } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	await ensureSitesTables(ctx.env.DB);
	const row = await ctx.env.DB.prepare(
		`SELECT domain FROM ep_sites_domains WHERE id = ? AND site_id = ? LIMIT 1`,
	).bind(domainId, site.id).first<{ domain: string }>();
	if (!row) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
	await ctx.env.DB.prepare(`DELETE FROM ep_sites_domains WHERE id = ? AND site_id = ?`)
		.bind(domainId, site.id).run();
	invalidateDomainCache();
	await auditSite(ctx, request, "sites.domain_removed", { siteId: site.id, slug: site.slug, domain: row.domain });
	return NextResponse.json({ ok: true });
}
