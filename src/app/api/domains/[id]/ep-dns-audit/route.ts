import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { runExtendedDnsAudit } from "@/lib/domains/ep-dns-audit";
import { getDomainForUser } from "@/lib/domains/service";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageDomainsAndGroups) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const { id } = await params;
	const domain = await getDomainForUser(env, user.id, id);
	if (!domain) {
		return NextResponse.json({ error: "Domain not found" }, { status: 404 });
	}

	const mailHost = process.env.MAIL_HOSTNAME?.trim() || `mail.${domain.hostname}`;
	let workspaceHost = `workspace.${domain.hostname}`;
	const rawAppUrl = (env as unknown as Record<string, unknown>).APP_URL ?? process.env.APP_URL;
	if (typeof rawAppUrl === "string" && rawAppUrl.trim()) {
		try {
			workspaceHost = new URL(rawAppUrl.trim()).hostname;
		} catch {
			// Keep default
		}
	}

	const report = await runExtendedDnsAudit({
		domain: domain.hostname,
		mailHost,
		workspaceHost,
	});

	return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
}
