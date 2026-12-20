import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { normalizeBlocks, normalizePagePath, sanitizeSiteCss, sanitizeSiteHtml, SITE_MAX_CSS_CHARS, SITE_MAX_HTML_CHARS, SITE_MAX_PAGES } from "@/lib/sites/blocks";
import { isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, listSitePages, validateBlockReferences } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string }> };

const createPageSchema = z.object({
	title: z.string().trim().min(1).max(200),
	path: z.string().max(191),
	blocks: z.array(z.unknown()).max(500).optional(),
	html: z.string().max(SITE_MAX_HTML_CHARS).optional(),
	css: z.string().max(SITE_MAX_CSS_CHARS).optional(),
});

export async function POST(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "editor");
	if (found instanceof NextResponse) return found;
	const { site } = found;

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 512 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createPageSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid page payload" }, { status: 400 });
	const path = normalizePagePath(parsed.data.path);
	if (path === null || path === "") {
		return NextResponse.json({ error: "Invalid page path" }, { status: 400 });
	}
	const pages = await listSitePages(ctx.env.DB, site.id);
	if (pages.length >= SITE_MAX_PAGES) {
		return NextResponse.json({ error: `A site can have at most ${SITE_MAX_PAGES} pages` }, { status: 400 });
	}
	if (pages.some((page) => page.path === path)) {
		return NextResponse.json({ error: "A page with this path already exists" }, { status: 409 });
	}
	const blocks = normalizeBlocks(parsed.data.blocks ?? []);
	const html = sanitizeSiteHtml(parsed.data.html ?? "");
	const css = sanitizeSiteCss(parsed.data.css ?? "");
	const referenceError = await validateBlockReferences(ctx.env.DB, site.ownerId, blocks);
	if (referenceError) return NextResponse.json({ error: referenceError }, { status: 400 });

	await ensureSitesTables(ctx.env.DB);
	const pageId = newId("spg");
	const now = Date.now();
	const sortOrder = pages.reduce((max, page) => Math.max(max, page.sortOrder), -1) + 1;
	try {
		await ctx.env.DB.prepare(
			`INSERT INTO ep_sites_pages (id, site_id, path, title, blocks_json, custom_html, custom_css, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(pageId, site.id, path, parsed.data.title, JSON.stringify(blocks), html, css, sortOrder, now, now).run();
	} catch {
		return NextResponse.json({ error: "A page with this path already exists" }, { status: 409 });
	}
	await ctx.env.DB.prepare(`UPDATE ep_sites SET updated_at = ? WHERE id = ?`).bind(now, site.id).run();
	return NextResponse.json(
		{ page: { id: pageId, siteId: site.id, path, title: parsed.data.title, blocks, html, css, sortOrder, createdAt: now, updatedAt: now } },
		{ status: 201 },
	);
}
