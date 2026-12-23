import { NextResponse } from "next/server";
import { orgAllowsModule } from "@/lib/admin/org";
import { recordAudit } from "@/lib/audit/audit-log";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { checkModuleAccess } from "@/lib/workspace/module-access";
import { getSiteById, getSiteRole, type SiteRow } from "./store";
import { siteRoleAtLeast, type SiteRole } from "./permissions";

/**
 * Shared gate for every OpenSites API route, mirroring the Forms routes:
 * module enabled (fail-closed, default off — only Drive is on by default),
 * signed-in user, organisation-unit allowance, and a same-origin check on
 * mutations. Returns either the context or the error response to send.
 */
export type SitesContext = {
	env: CloudflareEnv;
	user: Awaited<ReturnType<typeof requireUser>>;
};

export async function requireSitesUser(request: Request): Promise<SitesContext | NextResponse> {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "sites"))) {
		return NextResponse.json({ error: "Sites module is disabled" }, { status: 403 });
	}
	let user: SitesContext["user"];
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (request.method !== "GET" && request.method !== "HEAD" && !hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const access = await checkModuleAccess(env.DB, user, "sites", request);
	if (!access.allowed) {
		return NextResponse.json({ error: "Sites access denied" }, { status: 403 });
	}
	if (!(await orgAllowsModule(env.DB, user.id, "sites"))) {
		return NextResponse.json({ error: "Sites is disabled for your organization unit" }, { status: 403 });
	}
	return { env, user };
}

export function isErrorResponse(value: SitesContext | NextResponse): value is NextResponse {
	return value instanceof NextResponse;
}

/**
 * Loads a site and the caller's role, enforcing a minimum role. A site the
 * caller has no role on answers 404, so site ids cannot be probed.
 */
export async function requireSiteRole(
	ctx: SitesContext,
	siteId: string,
	minimum: SiteRole,
): Promise<{ site: SiteRow; role: SiteRole } | NextResponse> {
	const site = await getSiteById(ctx.env.DB, siteId);
	if (!site) return NextResponse.json({ error: "Site not found" }, { status: 404 });
	const role = await getSiteRole(ctx.env.DB, site, ctx.user.id);
	if (!role) return NextResponse.json({ error: "Site not found" }, { status: 404 });
	if (!siteRoleAtLeast(role, minimum)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	return { site, role };
}

/** Audit trail for the security-relevant site actions (never throws). */
export async function auditSite(
	ctx: SitesContext,
	request: Request,
	action: string,
	metadata: Record<string, unknown>,
): Promise<void> {
	await recordAudit(ctx.env, { actorUserId: ctx.user.id, action, metadata, request });
}
