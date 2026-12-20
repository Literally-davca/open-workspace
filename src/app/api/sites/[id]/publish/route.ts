import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { invalidateDomainCache, listSitePages, publishSite } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string }> };

const publishSchema = z.object({ note: z.string().max(200).optional() });

export async function POST(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	let raw: unknown = {};
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		raw = {};
	}
	const parsed = publishSchema.safeParse(raw ?? {});
	const pages = await listSitePages(ctx.env.DB, site.id);
	if (!pages.length) return NextResponse.json({ error: "Site has no pages" }, { status: 400 });
	try {
		const version = await publishSite(ctx.env.DB, site, ctx.user.id, parsed.success ? parsed.data.note ?? "" : "");
		await auditSite(ctx, request, "sites.published", {
			siteId: site.id, slug: site.slug, visibility: site.visibility, versionNo: version.versionNo,
		});
		return NextResponse.json({ version, publishedVersionId: version.id });
	} catch {
		return NextResponse.json({ error: "Publishing failed, please retry" }, { status: 409 });
	}
}

/** Unpublishing is the owner's kill switch: the public route serves 404 after it. */
export async function DELETE(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	await ctx.env.DB.prepare(`UPDATE ep_sites SET published_version_id = NULL, updated_at = ? WHERE id = ?`)
		.bind(Date.now(), site.id).run();
	invalidateDomainCache();
	await auditSite(ctx, request, "sites.unpublished", { siteId: site.id, slug: site.slug });
	return NextResponse.json({ ok: true, publishedVersionId: null });
}
