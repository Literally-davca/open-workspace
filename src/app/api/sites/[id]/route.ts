import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { isValidSiteSlug, isValidThemeColor, sanitizeSiteCss, SITE_MAX_CSS_CHARS } from "@/lib/sites/blocks";
import { siteTxtRecordName, siteTxtRecordValue } from "@/lib/sites/domains";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import {
	ensureSitesTables,
	invalidateDomainCache,
	listSiteDomains,
	listSiteMembers,
	listSitePages,
	listSiteVersions,
	slugTaken,
} from "@/lib/sites/store";

type Params = { params: Promise<{ id: string }> };

const patchSiteSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	description: z.string().max(500).optional(),
	themeColor: z.string().refine(isValidThemeColor, "Invalid theme colour").optional(),
	slug: z.string().trim().max(63).optional(),
	visibility: z.enum(["internal", "public"]).optional(),
	customCss: z.string().max(SITE_MAX_CSS_CHARS).optional(),
});

export async function GET(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "viewer");
	if (found instanceof NextResponse) return found;
	const { site, role } = found;
	const [pages, members, domains, versions] = await Promise.all([
		listSitePages(ctx.env.DB, site.id),
		listSiteMembers(ctx.env.DB, site.id),
		listSiteDomains(ctx.env.DB, site.id),
		listSiteVersions(ctx.env.DB, site.id),
	]);
	return NextResponse.json(
		{
			site,
			role,
			pages,
			members,
			// The TXT token is only useful to whoever manages domains; editors
			// and viewers see that a domain exists, not how to verify it.
			domains: domains.map((domain) => ({
				id: domain.id,
				domain: domain.domain,
				verifiedAt: domain.verifiedAt,
				createdAt: domain.createdAt,
				...(role === "owner"
					? { txtName: siteTxtRecordName(domain.domain), txtValue: siteTxtRecordValue(domain.txtToken) }
					: {}),
			})),
			versions,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PATCH(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site, role } = found;

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 128 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchSiteSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid site payload" }, { status: 400 });
	const data = parsed.data;

	// Address and audience are the owner's call; editors shape content.
	if ((data.slug !== undefined || data.visibility !== undefined) && role !== "owner") {
		return NextResponse.json({ error: "Only the owner can change the slug or visibility" }, { status: 403 });
	}
	let slug = site.slug;
	if (data.slug !== undefined) {
		slug = data.slug.toLowerCase();
		if (!isValidSiteSlug(slug)) {
			return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
		}
		if (await slugTaken(ctx.env.DB, slug, site.id)) {
			return NextResponse.json({ error: "Slug is already taken" }, { status: 409 });
		}
	}
	const now = Date.now();
	try {
		await ctx.env.DB.prepare(
			`UPDATE ep_sites SET title = ?, description = ?, theme_color = ?, custom_css = ?, slug = ?, visibility = ?, updated_at = ?
			 WHERE id = ?`,
		).bind(
			data.title ?? site.title,
			data.description ?? site.description,
			data.themeColor ?? site.themeColor,
			data.customCss !== undefined ? sanitizeSiteCss(data.customCss) : site.customCss,
			slug,
			data.visibility ?? site.visibility,
			now,
			site.id,
		).run();
	} catch {
		return NextResponse.json({ error: "Slug is already taken" }, { status: 409 });
	}
	if (data.visibility !== undefined && data.visibility !== site.visibility) {
		await auditSite(ctx, request, "sites.visibility_changed", {
			siteId: site.id, slug, visibility: data.visibility,
		});
	}
	if (slug !== site.slug) invalidateDomainCache();
	return NextResponse.json({
		site: {
			...site,
			title: data.title ?? site.title,
			description: data.description ?? site.description,
			themeColor: data.themeColor ?? site.themeColor,
			customCss: data.customCss !== undefined ? sanitizeSiteCss(data.customCss) : site.customCss,
			slug,
			visibility: data.visibility ?? site.visibility,
			updatedAt: now,
		},
	});
}

export async function DELETE(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	await ensureSitesTables(ctx.env.DB);
	for (const table of ["ep_sites_domains", "ep_sites_versions", "ep_sites_members", "ep_sites_pages"]) {
		await ctx.env.DB.prepare(`DELETE FROM ${table} WHERE site_id = ?`).bind(site.id).run();
	}
	await ctx.env.DB.prepare(`DELETE FROM ep_sites WHERE id = ?`).bind(site.id).run();
	invalidateDomainCache();
	await auditSite(ctx, request, "sites.site_deleted", { siteId: site.id, slug: site.slug });
	return NextResponse.json({ ok: true });
}
