import { NextResponse } from "next/server";
import { queryDns } from "@/lib/dns-query";
import { siteTxtRecordName, txtRecordsProveOwnership } from "@/lib/sites/domains";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, invalidateDomainCache } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; domainId: string }> };

/**
 * Checks the ownership TXT record over DNS-over-HTTPS. Only a verified
 * domain routes traffic (see src/proxy.ts); a failed check changes nothing.
 */
export async function POST(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, domainId } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	await ensureSitesTables(ctx.env.DB);
	const row = await ctx.env.DB.prepare(
		`SELECT domain, txt_token, verified_at FROM ep_sites_domains WHERE id = ? AND site_id = ? LIMIT 1`,
	).bind(domainId, site.id).first<{ domain: string; txt_token: string; verified_at: number | null }>();
	if (!row) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
	if (row.verified_at !== null && row.verified_at !== undefined) {
		return NextResponse.json({ ok: true, verifiedAt: Number(row.verified_at) });
	}
	let records: string[];
	try {
		records = await queryDns(siteTxtRecordName(row.domain), "TXT");
	} catch {
		return NextResponse.json(
			{ error: "DNS lookup failed, please try again in a moment" },
			{ status: 502 },
		);
	}
	if (!txtRecordsProveOwnership(records, row.txt_token)) {
		return NextResponse.json({ ok: false, verifiedAt: null });
	}
	const now = Date.now();
	await ctx.env.DB.prepare(
		`UPDATE ep_sites_domains SET verified_at = ?, updated_at = ? WHERE id = ? AND site_id = ?`,
	).bind(now, now, domainId, site.id).run();
	invalidateDomainCache();
	await auditSite(ctx, request, "sites.domain_verified", { siteId: site.id, slug: site.slug, domain: row.domain });
	return NextResponse.json({ ok: true, verifiedAt: now });
}
