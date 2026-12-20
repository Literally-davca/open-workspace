import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, getSiteVersionSnapshot, invalidateDomainCache } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; versionId: string }> };

const restoreSchema = z.object({ mode: z.enum(["publish", "draft"]) });

/**
 * Rollback without rewriting history: "publish" points the live site at an
 * older snapshot again; "draft" copies a snapshot's pages back into the
 * editor (replacing current draft pages) so it can be edited and
 * re-published as a new version.
 */
export async function POST(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, versionId } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = restoreSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid restore payload" }, { status: 400 });
	const snapshot = await getSiteVersionSnapshot(ctx.env.DB, site.id, versionId);
	if (!snapshot) return NextResponse.json({ error: "Version not found" }, { status: 404 });

	await ensureSitesTables(ctx.env.DB);
	const now = Date.now();
	if (parsed.data.mode === "publish") {
		// The snapshot carries the visibility it was published with; making it
		// live again restores that audience too, so only the owner may do it
		// when it would widen access beyond the current setting.
		if (snapshot.visibility === "public" && site.visibility !== "public" && site.ownerId !== ctx.user.id) {
			return NextResponse.json(
				{ error: "Only the owner can restore a public version" },
				{ status: 403 },
			);
		}
		await ctx.env.DB.prepare(
			`UPDATE ep_sites SET published_version_id = ?, visibility = ?, updated_at = ? WHERE id = ?`,
		).bind(versionId, snapshot.visibility, now, site.id).run();
		invalidateDomainCache();
		await auditSite(ctx, request, "sites.version_restored", { siteId: site.id, slug: site.slug, versionId });
		return NextResponse.json({ ok: true, publishedVersionId: versionId, visibility: snapshot.visibility });
	}

	await ctx.env.DB.prepare(`DELETE FROM ep_sites_pages WHERE site_id = ?`).bind(site.id).run();
	for (const [index, page] of snapshot.pages.entries()) {
		await ctx.env.DB.prepare(
			`INSERT INTO ep_sites_pages (id, site_id, path, title, blocks_json, custom_html, custom_css, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(newId("spg"), site.id, page.path, page.title, JSON.stringify(page.blocks), page.html, page.css, index, now, now).run();
	}
	await ctx.env.DB.prepare(`UPDATE ep_sites SET custom_css = ?, updated_at = ? WHERE id = ?`).bind(snapshot.customCss, now, site.id).run();
	await auditSite(ctx, request, "sites.version_copied_to_draft", { siteId: site.id, slug: site.slug, versionId });
	return NextResponse.json({ ok: true });
}
