import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import {
	createOidcTransaction,
	discoverOidc,
	getEffectiveOidcConfig,
	getOidcRedirectUri,
	OIDC_TX_COOKIE,
	sealOidcTransaction,
} from "@/lib/auth/oidc";

export async function GET(request: Request) {
	const env = getEnv();
	const config = await getEffectiveOidcConfig(env);
	if (!config.enabled) {
		return NextResponse.json({ error: "OIDC sign-in is not enabled" }, { status: 404 });
	}

	try {
		const discovery = await discoverOidc(config.issuer);
		const url = new URL(request.url);
		const returnTo = url.searchParams.get("returnTo") ?? "/";
		const { tx, codeChallenge } = createOidcTransaction(returnTo);
		const redirectUri = getOidcRedirectUri(env, request);

		const authUrl = new URL(discovery.authorization_endpoint);
		authUrl.searchParams.set("response_type", "code");
		authUrl.searchParams.set("client_id", config.clientId);
		authUrl.searchParams.set("redirect_uri", redirectUri);
		authUrl.searchParams.set("scope", config.scopes);
		authUrl.searchParams.set("state", tx.state);
		authUrl.searchParams.set("nonce", tx.nonce);
		authUrl.searchParams.set("code_challenge", codeChallenge);
		authUrl.searchParams.set("code_challenge_method", "S256");

		const response = NextResponse.redirect(authUrl.toString());
		response.cookies.set(OIDC_TX_COOKIE, sealOidcTransaction(tx, config), {
			httpOnly: true,
			secure: process.env.NODE_ENV === "production",
			sameSite: "lax",
			path: "/",
			maxAge: 600,
		});
		return response;
	} catch (error) {
		const message = error instanceof Error ? error.message : "OIDC discovery failed";
		return NextResponse.json({ error: message }, { status: 502 });
	}
}
