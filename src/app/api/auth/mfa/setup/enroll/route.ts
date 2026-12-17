import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { allowLoginAttempt } from "@/lib/auth/rate-limit";
import { readJsonBody } from "@/lib/http/request";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { beginMfaEnrollment } from "@/lib/auth/mfa";
import { consumeLoginChallenge, createLoginChallenge, getLoginChallengeUserId } from "@/lib/auth/login-challenge";
import { TotpEncryptionKeyError } from "@/lib/auth/totp-secret";
import { authError } from "@/lib/http/auth-error";
import { isForeignBrowserRequest } from "@/lib/auth/origin";

const schema = z.object({ challengeToken: z.string().min(8).max(200) });

/**
 * Enrolment for an account whose administrator-enforced 2FA grace period has
 * run out. The password step already proved the password and handed back a
 * login challenge; that challenge (never a session) is the only credential
 * here, it is rotated on enrolment so scanning the QR gets a fresh window,
 * and no session exists until the confirm step proves a code.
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
	const parsed = schema.safeParse(body);
	if (!parsed.success) return authError("invalid_request", 400);
	if (!(await allowLoginAttempt(env, request))) {
		return authError("rate_limited", 429, { "Retry-After": "60" });
	}
	const userId = await getLoginChallengeUserId(env, parsed.data.challengeToken);
	if (!userId) return authError("passkey_expired", 401);
	const [user] = await getDb(env).select().from(users).where(eq(users.id, userId)).limit(1);
	if (!user || user.disabled || user.deletedAt) return authError("account_disabled", 403);
	if (user.totpEnabled) return authError("invalid_request", 409);
	let enrollment;
	try {
		enrollment = await beginMfaEnrollment(env, user);
	} catch (error) {
		if (error instanceof TotpEncryptionKeyError) return authError("mfa_unavailable", 503);
		throw error;
	}
	// Rotate the challenge: the enrolment window is longer than a code entry.
	await consumeLoginChallenge(env, parsed.data.challengeToken);
	const challengeToken = await createLoginChallenge(env, user.id, 15);
	return NextResponse.json(
		{ ok: true, ...enrollment, challengeToken },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
