import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { createAppPairingToken } from "@/lib/auth/app-pairing";
import { getEnv } from "@/lib/cloudflare";

export async function POST(request: Request) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const body = (await request.json().catch(() => ({}))) as { target?: unknown };
	const target = body?.target === "mobile" ? "mobile" : "desktop";
	const { token, shortCode, expiresAt } = await createAppPairingToken(env.DB, user.id, target);
	const origin = new URL(request.url).origin;
	const deepLink = `openworkspace://connect?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(token)}`;
	const mobileLink = `openworkspace://connect?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(token)}&target=mobile`;

	return NextResponse.json(
		{
			deepLink,
			mobileLink,
			shortCode,
			expiresAt,
			serverUrl: origin,
		},
		{ status: 201, headers: { "Cache-Control": "no-store" } },
	);
}
