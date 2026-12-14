import { NextResponse } from "next/server";
import { z } from "zod";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEffectiveOidcConfig, getOidcRedirectUri, saveOidcSettings } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";

const updateOidcSchema = z.object({
	enabled: z.boolean().optional(),
	providerName: z.string().trim().min(1).max(60).optional(),
	issuer: z.string().trim().max(500).optional(),
	clientId: z.string().trim().max(255).optional(),
	clientSecret: z.string().max(500).optional(),
	scopes: z.string().trim().max(255).optional(),
	adminGroup: z.string().trim().max(120).optional(),
	managerGroup: z.string().trim().max(120).optional(),
	guestGroup: z.string().trim().max(120).optional(),
	autoProvision: z.boolean().optional(),
	disableLocalLogin: z.boolean().optional(),
	allowUnverifiedEmailLink: z.boolean().optional(),
});

async function requirePrimary(env: CloudflareEnv, request: Request): Promise<NextResponse | null> {
	try {
		assertPrimaryAdmin(await requireUser(env, request));
		return null;
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
}

export async function GET(request: Request) {
	const env = getEnv();
	const denied = await requirePrimary(env, request);
	if (denied) return denied;

	const cfg = await getEffectiveOidcConfig(env);
	return NextResponse.json(
		{
			settings: {
				enabled: cfg.enabled,
				providerName: cfg.providerName,
				issuer: cfg.issuer,
				clientId: cfg.clientId,
				hasClientSecret: Boolean(cfg.clientSecret),
				scopes: cfg.scopes,
				adminGroup: cfg.adminGroup,
				managerGroup: cfg.managerGroup,
				guestGroup: cfg.guestGroup,
				autoProvision: cfg.autoProvision,
				disableLocalLogin: cfg.disableLocalLogin,
				allowUnverifiedEmailLink: cfg.allowUnverifiedEmailLink,
				redirectUri: getOidcRedirectUri(env, request),
			},
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	const denied = await requirePrimary(env, request);
	if (denied) return denied;

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateOidcSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid OIDC settings", details: parsed.error.flatten() }, { status: 400 });
	}

	const saved = await saveOidcSettings(env, parsed.data);
	return NextResponse.json({
		settings: {
			enabled: saved.enabled,
			providerName: saved.providerName,
			issuer: saved.issuer,
			clientId: saved.clientId,
			hasClientSecret: Boolean(saved.clientSecret),
			scopes: saved.scopes,
			adminGroup: saved.adminGroup,
			managerGroup: saved.managerGroup,
			guestGroup: saved.guestGroup,
			autoProvision: saved.autoProvision,
			disableLocalLogin: saved.disableLocalLogin,
			allowUnverifiedEmailLink: saved.allowUnverifiedEmailLink,
			redirectUri: getOidcRedirectUri(env, request),
		},
	});
}
