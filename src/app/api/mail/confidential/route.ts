import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { listConfidentialMessages, revokeConfidentialMessage } from "@/lib/email/wave1";

/** The sender's confidential messages, for expiry/revoke management. */
export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const messages = await listConfidentialMessages(env.DB, user.id);
	return NextResponse.json({ messages }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "id query parameter is required" }, { status: 400 });
	const revoked = await revokeConfidentialMessage(env.DB, id, user.id);
	if (!revoked) return NextResponse.json({ error: "Not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
