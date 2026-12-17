import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { assertAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { readJsonBody } from "@/lib/http/request";
import { getMfaPolicy, setMfaPolicy, MFA_GRACE_DAYS_MAX } from "@/lib/auth/mfa-policy";
import { hasTotpEncryptionKey } from "@/lib/auth/totp-secret";
import { recordAuthActivity } from "@/lib/auth/activity";

const updateSchema = z.object({
	enforcement: z.enum(["off", "admins", "all"]),
	graceDays: z.number().int().min(0).max(MFA_GRACE_DAYS_MAX),
});

function serialize(policy: Awaited<ReturnType<typeof getMfaPolicy>>, env: CloudflareEnv) {
	return {
		enforcement: policy.enforcement,
		graceDays: policy.graceDays,
		enforcedSince: policy.enforcedSince?.toISOString() ?? null,
		// Enrolment fails closed without a key, so the admin UI warns before
		// anyone is locked into a setup flow that cannot store a secret.
		totpEncryptionReady: hasTotpEncryptionKey(env),
	};
}

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	return NextResponse.json(serialize(await getMfaPolicy(env), env), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function PUT(request: Request) {
	const env = getEnv();
	let admin;
	try {
		admin = await requireUser(env, request);
		assertAdmin(admin);
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const parsed = updateSchema.safeParse(await readJsonBody(request, 16 * 1024).catch(() => null));
	if (!parsed.success) return NextResponse.json({ error: "Invalid policy" }, { status: 400 });
	// Refuse to enforce what nobody could enrol into: without an encryption
	// key TOTP enrolment is unavailable and covered accounts would be stuck
	// at the setup screen once grace runs out (passkey-only accounts aside).
	if (parsed.data.enforcement !== "off" && !hasTotpEncryptionKey(env)) {
		return NextResponse.json(
			{
				error:
					"Set TOTP_ENCRYPTION_KEY (or DRIVE_ENCRYPTION_KEY) of at least 32 characters in the server environment and restart before enforcing two-factor authentication.",
				code: "mfa_unavailable",
			},
			{ status: 503 },
		);
	}
	const policy = await setMfaPolicy(env, parsed.data);
	await recordAuthActivity(env, { action: "auth.mfa_policy_changed", userId: admin.id, request }).catch(() => undefined);
	return NextResponse.json(serialize(policy, env), { headers: { "Cache-Control": "no-store" } });
}
