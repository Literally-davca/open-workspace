import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { requireSessionUser } from "@/lib/api/auth";
import { readJsonBody } from "@/lib/http/request";
import { getDb } from "@/db";
import { disableMfa } from "@/lib/auth/mfa";
import { mfaDisableSchema } from "@/lib/validators";
import { getSessionTokenFromRequestHeaders, revokeAllUserKeys } from "@/lib/auth/session";
import { authorizeSecurityChange } from "@/lib/auth/webauthn/authorize";
import { bumpSecurityVersion } from "@/lib/auth/webauthn/grants";
import { authError } from "@/lib/http/auth-error";
import { getMfaPolicy, mfaPolicyApplies } from "@/lib/auth/mfa-policy";

/** Turning MFA off needs a fresh proof, so a stolen session alone cannot do it. */
export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return authError("session_expired", 401);
	const parsed = mfaDisableSchema.safeParse(await readJsonBody(request, 16 * 1024).catch(() => null));
	if (!parsed.success) return authError("verification_required", 400);
	// Under an administrator-enforced policy the last factor stays: TOTP can
	// only go when a passkey remains to satisfy the policy.
	if (auth.user.passkeyCount === 0 && mfaPolicyApplies(await getMfaPolicy(env), auth.user)) {
		return authError("mfa_policy_required", 409);
	}
	// The password path must always present a current authenticator or recovery
	// code. A step-up grant already proves the required factor(s).
	if (!(await authorizeSecurityChange(env, auth.user, getSessionTokenFromRequestHeaders(request), parsed.data, "mfa.disable", { requireCode: true }))) {
		return authError("verification_failed", 401);
	}
	await disableMfa(env, auth.user.id);
	await bumpSecurityVersion(getDb(env), auth.user.id);
	await revokeAllUserKeys(env, auth.user.id);
	return NextResponse.json({ ok: true });
}
