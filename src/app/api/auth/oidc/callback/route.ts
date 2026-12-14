import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import {
	decodeJwtPayload,
	discoverOidc,
	getOidcConfig,
	getOidcRedirectUri,
	OIDC_TX_COOKIE,
	resolveOrProvisionOidcUser,
	unsealOidcTransaction,
} from "@/lib/auth/oidc";
import { createSession, SESSION_COOKIE } from "@/lib/auth/session";

function loginErrorRedirect(requestUrl: string, reason: string) {
	const target = new URL("/login", requestUrl);
	target.searchParams.set("oidcError", reason);
	return NextResponse.redirect(target.toString());
}

export async function GET(request: Request) {
	const env = getEnv();
	const config = getOidcConfig(env);
	if (!config.enabled) {
		return loginErrorRedirect(request.url, "disabled");
	}

	const url = new URL(request.url);
	const oidcError = url.searchParams.get("error");
	if (oidcError) {
		return loginErrorRedirect(request.url, oidcError);
	}

	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	if (!code || !state) {
		return loginErrorRedirect(request.url, "missing_params");
	}

	const jar = await cookies();
	const tx = unsealOidcTransaction(jar.get(OIDC_TX_COOKIE)?.value, config);
	if (!tx || tx.state !== state) {
		return loginErrorRedirect(request.url, "invalid_state");
	}

	try {
		const discovery = await discoverOidc(config.issuer);
		const redirectUri = getOidcRedirectUri(env, request.url);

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
			return loginErrorRedirect(request.url, "token_exchange_failed");
		}

		const tokenJson = (await tokenRes.json()) as {
			access_token?: string;
			id_token?: string;
		};

		let claims: Record<string, unknown> = {};
		if (tokenJson.id_token) {
			const idClaims = decodeJwtPayload(tokenJson.id_token);
			if (idClaims.nonce && idClaims.nonce !== tx.nonce) {
				return loginErrorRedirect(request.url, "invalid_nonce");
			}
			claims = { ...idClaims };
		}

		// Fetch userinfo when available to ensure `email`, `email_verified`, and `groups` are fresh.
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
			return loginErrorRedirect(request.url, "missing_sub");
		}

		const groups = Array.isArray(claims.groups)
			? claims.groups.filter((g): g is string => typeof g === "string")
			: [];

		const { userId } = await resolveOrProvisionOidcUser(env, config, {
			sub,
			email: typeof claims.email === "string" ? claims.email : undefined,
			emailVerified: claims.email_verified === true,
			name: typeof claims.name === "string" ? claims.name : typeof claims.preferred_username === "string" ? claims.preferred_username : undefined,
			groups,
		});

		const sessionToken = await createSession(env, userId);
		const redirectTarget = new URL(tx.returnTo || "/", request.url);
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
		console.error("OIDC callback failed", error);
		return loginErrorRedirect(request.url, "callback_failed");
	}
}
