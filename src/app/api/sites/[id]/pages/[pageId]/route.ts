import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { normalizeBlocks, normalizePagePath, sanitizeSiteCss, sanitizeSiteHtml, SITE_MAX_CSS_CHARS, SITE_MAX_HTML_CHARS } from "@/lib/sites/blocks";
import { isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, listSitePages, validateBlockReferences } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string; pageId: string }> };

const updatePageSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	path: z.string().max(191).optional(),
	blocks: z.array(z.unknown()).max(500).optional(),
	sortOrder: z.number().int().min(0).max(1000).optional(),
	html: z.string().max(SITE_MAX_HTML_CHARS).optional(),
	css: z.string().max(SITE_MAX_CSS_CHARS).optional(),
});

export async function PUT(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, pageId } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;

	const pages = await listSitePages(ctx.env.DB, site.id);
	const page = pages.find((candidate) => candidate.id === pageId);
	if (!page) return NextResponse.json({ error: "Page not found" }, { status: 404 });

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 512 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updatePageSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid page payload" }, { status: 400 });

	let path = page.path;
	if (parsed.data.path !== undefined) {
		const normalized = normalizePagePath(parsed.data.path);
		if (normalized === null) return NextResponse.json({ error: "Invalid page path" }, { status: 400 });
		// The home page keeps the empty path; another page cannot take it.
		if ((page.path === "") !== (normalized === "")) {
			return NextResponse.json({ error: "The home page path cannot be changed" }, { status: 400 });
		}
		if (pages.some((candidate) => candidate.id !== page.id && candidate.path === normalized)) {
			return NextResponse.json({ error: "A page with this path already exists" }, { status: 409 });
		}
		path = normalized;
	}
	const blocks = parsed.data.blocks !== undefined ? normalizeBlocks(parsed.data.blocks) : page.blocks;
	const html = parsed.data.html !== undefined ? sanitizeSiteHtml(parsed.data.html) : page.html;
	const css = parsed.data.css !== undefined ? sanitizeSiteCss(parsed.data.css) : page.css;
	if (parsed.data.blocks !== undefined) {
		const referenceError = await validateBlockReferences(ctx.env.DB, site.ownerId, blocks);
		if (referenceError) return NextResponse.json({ error: referenceError }, { status: 400 });
	}
	const now = Date.now();
	await ensureSitesTables(ctx.env.DB);
	try {
		await ctx.env.DB.prepare(
			`UPDATE ep_sites_pages SET title = ?, path = ?, blocks_json = ?, custom_html = ?, custom_css = ?, sort_order = ?, updated_at = ?
			 WHERE id = ? AND site_id = ?`,
		).bind(
			parsed.data.title ?? page.title,
			path,
			JSON.stringify(blocks),
			html,
			css,
			parsed.data.sortOrder ?? page.sortOrder,
			now,
			page.id,
			site.id,
		).run();
	} catch {
		return NextResponse.json({ error: "A page with this path already exists" }, { status: 409 });
	}
	await ctx.env.DB.prepare(`UPDATE ep_sites SET updated_at = ? WHERE id = ?`).bind(now, site.id).run();
	return NextResponse.json({
		page: {
			...page,
			title: parsed.data.title ?? page.title,
			path,
			blocks,
			html,
			css,
			sortOrder: parsed.data.sortOrder ?? page.sortOrder,
			updatedAt: now,
		},
	});
}

export async function DELETE(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id, pageId } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	const pages = await listSitePages(ctx.env.DB, site.id);
	const page = pages.find((candidate) => candidate.id === pageId);
	if (!page) return NextResponse.json({ error: "Page not found" }, { status: 404 });
	if (page.path === "") {
		return NextResponse.json({ error: "The home page cannot be deleted" }, { status: 400 });
	}
	await ctx.env.DB.prepare(`DELETE FROM ep_sites_pages WHERE id = ? AND site_id = ?`)
		.bind(page.id, site.id).run();
	await ctx.env.DB.prepare(`UPDATE ep_sites SET updated_at = ? WHERE id = ?`).bind(Date.now(), site.id).run();
	return NextResponse.json({ ok: true });
}
