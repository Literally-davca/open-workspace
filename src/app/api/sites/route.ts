import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { isValidSiteSlug, slugifySiteTitle } from "@/lib/sites/blocks";
import { auditSite, isErrorResponse, requireSitesUser } from "@/lib/sites/server";
import { createSite, listSitesForUser, slugTaken } from "@/lib/sites/store";

const createSiteSchema = z.object({
	title: z.string().trim().min(1).max(200),
	slug: z.string().trim().max(63).optional(),
});

export async function GET(request: Request) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const sites = await listSitesForUser(ctx.env.DB, ctx.user.id);
	return NextResponse.json({ sites }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSiteSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid site payload" }, { status: 400 });

	let slug = parsed.data.slug?.toLowerCase() ?? slugifySiteTitle(parsed.data.title);
	if (!slug || !isValidSiteSlug(slug)) {
		return NextResponse.json(
			{ error: "Slug must be 3-63 lower-case letters, digits and dashes, and not a reserved word" },
			{ status: 400 },
		);
	}
	if (await slugTaken(ctx.env.DB, slug)) {
		// Auto-derived slugs get a numeric suffix instead of an error; an
		// explicitly requested slug is reported as taken.
		if (parsed.data.slug) return NextResponse.json({ error: "Slug is already taken" }, { status: 409 });
		let candidate = slug;
		for (let n = 2; n <= 50 && (await slugTaken(ctx.env.DB, candidate)); n += 1) {
			candidate = `${slug.slice(0, 60)}-${n}`;
		}
		if (await slugTaken(ctx.env.DB, candidate)) {
			return NextResponse.json({ error: "Slug is already taken" }, { status: 409 });
		}
		slug = candidate;
	}
	try {
		const site = await createSite(ctx.env.DB, { ownerId: ctx.user.id, slug, title: parsed.data.title });
		await auditSite(ctx, request, "sites.site_created", { siteId: site.id, slug: site.slug });
		return NextResponse.json({ site: { ...site, role: "owner" } }, { status: 201 });
	} catch {
		// UNIQUE(slug) race between the check above and the insert.
		return NextResponse.json({ error: "Slug is already taken" }, { status: 409 });
	}
}
