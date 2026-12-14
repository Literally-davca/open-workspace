import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getEffectiveOidcConfig } from "@/lib/auth/oidc";

export async function GET() {
	const env = getEnv();
	const config = await getEffectiveOidcConfig(env);
	return NextResponse.json(
		{
			enabled: config.enabled,
			providerName: config.providerName,
			disableLocalLogin: config.disableLocalLogin,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
