import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import {
	decodeJwtPayload,
	discoverOidc,
	getEffectiveOidcConfig,
	getOidcRedirectUri,
	getPublicOrigin,
	OIDC_TX_COOKIE,
	resolveOrProvisionOidcUser,
	unsealOidcTransaction,
} from "@/lib/auth/oidc";
import { createSession, SESSION_COOKIE } from "@/lib/auth/session";

function loginErrorRedirect(env: CloudflareEnv, request: Request, reason: string) {
	const origin = getPublicOrigin(env, request);
	const target = new URL("/login", origin);
	target.searchParams.set("oidcError", reason);
	return NextResponse.redirect(target.toString());
}

export async function GET(request: Request) {
	const env = getEnv();
	const config = await getEffectiveOidcConfig(env);
	if (!config.enabled) {
		return loginErrorRedirect(env, request, "disabled");
	}

	const url = new URL(request.url);
	const oidcError = url.searchParams.get("error");
	if (oidcError) {
		return loginErrorRedirect(env, request, oidcError);
	}

	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	if (!code || !state) {
		return loginErrorRedirect(env, request, "missing_params");
	}

	const jar = await cookies();
	const tx = unsealOidcTransaction(jar.get(OIDC_TX_COOKIE)?.value, config);
	if (!tx || tx.state !== state) {
		return loginErrorRedirect(env, request, "invalid_state");
	}

	try {
		const discovery = await discoverOidc(config.issuer);
		const redirectUri = getOidcRedirectUri(env, request);

		const tokenBody = new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri,
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code_verifier: tx.codeVerifier,
		});

		const tokenRes = await fetch(discovery.token_endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Accept: "application/json",
			},
			body: tokenBody.toString(),
			signal: AbortSignal.timeout(10_000),
		});

		if (!tokenRes.ok) {
			const detail = await tokenRes.text().catch(() => "");
			console.error("OIDC token exchange failed", tokenRes.status, detail.slice(0, 300));
			return loginErrorRedirect(env, request, `token_exchange_http_${tokenRes.status}`);
		}

		const tokenJson = (await tokenRes.json()) as {
			access_token?: string;
			id_token?: string;
		};

		let claims: Record<string, unknown> = {};
		if (tokenJson.id_token) {
			const idClaims = decodeJwtPayload(tokenJson.id_token);
			if (idClaims.nonce && idClaims.nonce !== tx.nonce) {
				return loginErrorRedirect(env, request, "invalid_nonce");
			}
			claims = { ...idClaims };
		}

		if (discovery.userinfo_endpoint && tokenJson.access_token) {
			const userInfoRes = await fetch(discovery.userinfo_endpoint, {
				headers: {
					Authorization: `Bearer ${tokenJson.access_token}`,
					Accept: "application/json",
				},
				signal: AbortSignal.timeout(8000),
			});
			if (userInfoRes.ok) {
				const userInfo = (await userInfoRes.json()) as Record<string, unknown>;
				claims = { ...claims, ...userInfo };
			}
		}

		const sub = typeof claims.sub === "string" ? claims.sub : "";
		if (!sub) {
			return loginErrorRedirect(env, request, "missing_sub");
		}

		const groups = Array.isArray(claims.groups)
			? claims.groups.filter((g): g is string => typeof g === "string")
			: [];

		const { userId } = await resolveOrProvisionOidcUser(env, config, {
			sub,
			email: typeof claims.email === "string" ? claims.email : undefined,
			emailVerified: typeof claims.email_verified === "boolean" ? claims.email_verified : undefined,
			name: typeof claims.name === "string" ? claims.name : typeof claims.preferred_username === "string" ? claims.preferred_username : undefined,
			groups,
		});

		const sessionToken = await createSession(env, userId);
		const origin = getPublicOrigin(env, request);
		const redirectTarget = new URL(tx.returnTo || "/", origin);
		const response = NextResponse.redirect(redirectTarget.toString());
		response.cookies.set(SESSION_COOKIE, sessionToken, {
			httpOnly: true,
			secure: process.env.NODE_ENV === "production",
			sameSite: "lax",
			path: "/",
			maxAge: 30 * 24 * 60 * 60,
		});
		response.cookies.set(OIDC_TX_COOKIE, "", {
			httpOnly: true,
			secure: process.env.NODE_ENV === "production",
			sameSite: "lax",
			path: "/",
			maxAge: 0,
		});
		return response;
	} catch (error) {
		const message = error instanceof Error ? error.message : "callback_failed";
		console.error("OIDC callback failed:", error);
		return loginErrorRedirect(env, request, message.slice(0, 120));
	}
}
