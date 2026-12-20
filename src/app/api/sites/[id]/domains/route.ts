import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { canClaimDomain, normalizeSiteDomain, siteTxtRecordName, siteTxtRecordValue } from "@/lib/sites/domains";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string }> };

const addDomainSchema = z.object({ domain: z.string().trim().max(253) });

function verificationToken(): string {
	const bytes = new Uint8Array(24);
	crypto.getRandomValues(bytes);
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Claims a custom domain for the site (owner-only). The claim alone serves
 * nothing: the domain starts unverified and only starts routing after the
 * TXT ownership check passes. One domain belongs to one site across the
 * whole workspace (UNIQUE), and the workspace's own host cannot be claimed.
 */
export async function POST(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = addDomainSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid domain payload" }, { status: 400 });
	const domain = normalizeSiteDomain(parsed.data.domain);
	if (!domain || !canClaimDomain(domain, ctx.env.APP_URL)) {
		return NextResponse.json(
			{ error: "Enter a public domain name (not an IP address, localhost, or this workspace's own host)" },
			{ status: 400 },
		);
	}
	await ensureSitesTables(ctx.env.DB);
	const existing = await ctx.env.DB.prepare(
		`SELECT id, site_id FROM ep_sites_domains WHERE domain = ? LIMIT 1`,
	).bind(domain).first<{ id: string; site_id: string }>();
	if (existing) {
		return NextResponse.json(
			{ error: existing.site_id === site.id ? "Domain is already added to this site" : "Domain is already claimed by another site" },
			{ status: 409 },
		);
	}
	const domainId = newId("sdom");
	const token = verificationToken();
	const now = Date.now();
	try {
		await ctx.env.DB.prepare(
			`INSERT INTO ep_sites_domains (id, site_id, domain, txt_token, verified_at, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`,
		).bind(domainId, site.id, domain, token, ctx.user.id, now, now).run();
	} catch {
		return NextResponse.json({ error: "Domain is already claimed" }, { status: 409 });
	}
	await auditSite(ctx, request, "sites.domain_added", { siteId: site.id, slug: site.slug, domain });
	return NextResponse.json(
		{
			domain: {
				id: domainId,
				domain,
				verifiedAt: null,
				createdAt: now,
				txtName: siteTxtRecordName(domain),
				txtValue: siteTxtRecordValue(token),
			},
		},
		{ status: 201 },
	);
}
