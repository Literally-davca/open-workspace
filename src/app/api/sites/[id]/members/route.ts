import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { isGrantableSiteRole } from "@/lib/sites/permissions";
import { auditSite, isErrorResponse, requireSiteRole, requireSitesUser } from "@/lib/sites/server";
import { ensureSitesTables, listSiteMembers } from "@/lib/sites/store";

type Params = { params: Promise<{ id: string }> };

const addMemberSchema = z.object({
	email: z.string().trim().email().max(320),
	role: z.string(),
});

/** Collaborators are workspace accounts, added by email; owner-only. */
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
	const parsed = addMemberSchema.safeParse(raw ?? {});
	if (!parsed.success || !isGrantableSiteRole(parsed.data.role)) {
		return NextResponse.json({ error: "Invalid member payload" }, { status: 400 });
	}
	const target = await ctx.env.DB.prepare(
		`SELECT id, email, name FROM users WHERE lower(email) = lower(?) AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1`,
	).bind(parsed.data.email).first<{ id: string; email: string; name: string }>().catch(() => null);
	if (!target) return NextResponse.json({ error: "No workspace account with that email" }, { status: 404 });
	if (target.id === site.ownerId) {
		return NextResponse.json({ error: "The owner already has full access" }, { status: 400 });
	}
	await ensureSitesTables(ctx.env.DB);
	const existing = await ctx.env.DB.prepare(
		`SELECT user_id FROM ep_sites_members WHERE site_id = ? AND user_id = ? LIMIT 1`,
	).bind(site.id, target.id).first<{ user_id: string }>();
	if (existing) {
		await ctx.env.DB.prepare(`UPDATE ep_sites_members SET role = ? WHERE site_id = ? AND user_id = ?`)
			.bind(parsed.data.role, site.id, target.id).run();
	} else {
		await ctx.env.DB.prepare(
			`INSERT INTO ep_sites_members (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`,
		).bind(site.id, target.id, parsed.data.role, Date.now()).run();
	}
	await auditSite(ctx, request, "sites.member_added", {
		siteId: site.id, slug: site.slug, role: parsed.data.role,
	});
	return NextResponse.json({ members: await listSiteMembers(ctx.env.DB, site.id) });
}

export async function DELETE(request: Request, { params }: Params) {
	const ctx = await requireSitesUser(request);
	if (isErrorResponse(ctx)) return ctx;
	const { id } = await params;
	const found = await requireSiteRole(ctx, id, "owner");
	if (found instanceof NextResponse) return found;
	const { site } = found;
	const userId = new URL(request.url).searchParams.get("userId") ?? "";
	if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 });
	await ctx.env.DB.prepare(`DELETE FROM ep_sites_members WHERE site_id = ? AND user_id = ?`)
		.bind(site.id, userId).run();
	await auditSite(ctx, request, "sites.member_removed", { siteId: site.id, slug: site.slug });
	return NextResponse.json({ members: await listSiteMembers(ctx.env.DB, site.id) });
}
