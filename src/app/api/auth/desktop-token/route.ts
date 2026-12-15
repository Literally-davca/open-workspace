import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { getEnv } from "@/lib/cloudflare";

/** Issues a revocable session token for the Open Workspace Desktop app after browser sign-in (OIDC/Passkey/password). */
export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const token = await createSession(env, user.id);
	return NextResponse.json(
		{
			token,
			user: {
				id: user.id,
				email: user.email,
				name: user.name || user.email,
			},
		},
		{ status: 201, headers: { "Cache-Control": "no-store" } },
	);
}
