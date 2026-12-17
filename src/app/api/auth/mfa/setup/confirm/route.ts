import { eq } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { mfaVerifySchema } from "@/lib/validators";
import { allowLoginAttempt } from "@/lib/auth/rate-limit";
import { readJsonBody } from "@/lib/http/request";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { recordAuthActivity } from "@/lib/auth/activity";
import { consumeLoginChallenge, getLoginChallengeUserId } from "@/lib/auth/login-challenge";
import { confirmMfaEnrollment } from "@/lib/auth/mfa";
import { clearSecondFactorAttempt, reserveSecondFactorAttempt } from "@/lib/auth/second-factor-attempts";
import { completeLogin } from "@/lib/auth/login-response";
import { authError } from "@/lib/http/auth-error";
import { isForeignBrowserRequest } from "@/lib/auth/origin";

/**
 * Finishes the enforced-2FA enrolment: proves a code from the new
 * authenticator, burns the login challenge, returns the one-time recovery
 * codes, and only then issues the session the password step withheld.
 */
export async function POST(request: Request) {
	const env = getEnv();
	if (isForeignBrowserRequest(request)) return authError("verification_failed", 403);
	let body: unknown;
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch (error) {
		return authError("invalid_request", error instanceof RequestBodyTooLargeError ? 413 : 400);
	}
	const parsed = mfaVerifySchema.safeParse(body);
	if (!parsed.success) return authError("invalid_request", 400);
	if (!(await allowLoginAttempt(env, request))) {
		return authError("rate_limited", 429, { "Retry-After": "60" });
	}
	const userId = await getLoginChallengeUserId(env, parsed.data.challengeToken);
	if (!userId) return authError("passkey_expired", 401);
	const [user] = await getDb(env).select().from(users).where(eq(users.id, userId)).limit(1);
	if (!user || user.disabled || user.deletedAt) return authError("account_disabled", 403);
	const attempt = await reserveSecondFactorAttempt(env, user.id, request);
	if (!attempt) return authError("rate_limited", 429, { "Retry-After": "900" });
	const result = await confirmMfaEnrollment(env, user, parsed.data.code);
	if (!result.ok) return authError("code_mismatch", 401);
	await clearSecondFactorAttempt(env, attempt);
	if (!(await consumeLoginChallenge(env, parsed.data.challengeToken))) {
		return authError("passkey_expired", 401);
	}
	const response = await completeLogin(env, request, user.id, {
		body: { method: "totp-enrolled", recoveryCodes: result.recoveryCodes },
	});
	await recordAuthActivity(env, { action: "auth.mfa_verified", userId: user.id, request });
	return response;
}
