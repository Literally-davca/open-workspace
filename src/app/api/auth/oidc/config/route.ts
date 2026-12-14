import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getOidcConfig } from "@/lib/auth/oidc";

export async function GET() {
	const env = getEnv();
	const config = getOidcConfig(env);
	return NextResponse.json(
		{
			enabled: config.enabled,
			providerName: config.providerName,
			disableLocalLogin: config.disableLocalLogin,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
