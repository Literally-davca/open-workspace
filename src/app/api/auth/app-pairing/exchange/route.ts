import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { getClientIp } from "@/lib/auth/client-ip";
import { consumeAppPairingToken } from "@/lib/auth/app-pairing";
import { createSession } from "@/lib/auth/session";
import { getEnv } from "@/lib/cloudflare";

const exchangeRateMap = new Map<string, { count: number; resetAt: number }>();

function allowExchange(ip: string): boolean {
	const now = Date.now();
	const entry = exchangeRateMap.get(ip);
	if (!entry || now > entry.resetAt) {
		exchangeRateMap.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
		return true;
	}
	if (entry.count >= 15) return false;
	entry.count += 1;
	return true;
}

/**
 * Exchanges a single-use 5-minute pairing token or 8-char short code for a revocable
 * Open Workspace session token (used by Desktop `openworkspace://connect` and mobile QR).
 */
export async function POST(request: Request) {
	const env = getEnv();
	const ip = getClientIp(request) || "unknown";
	if (!allowExchange(ip)) {
		return NextResponse.json({ error: "Too many pairing attempts" }, { status: 429 });
	}

	const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
	const code = typeof body?.code === "string" ? body.code.trim() : "";
	if (!code) {
		return NextResponse.json({ error: "Missing pairing code" }, { status: 400 });
	}

	const consumed = await consumeAppPairingToken(env.DB, code);
	if (!consumed) {
		return NextResponse.json({ error: "Pairing code is invalid or expired" }, { status: 401 });
	}

	const db = getDb(env);
	const [user] = await db
		.select({ id: users.id, email: users.email, name: users.name, disabled: users.disabled, deletedAt: users.deletedAt })
		.from(users)
		.where(eq(users.id, consumed.userId))
		.limit(1);

	if (!user || user.disabled || user.deletedAt) {
		// Same answer as an unknown account: a disabled/deleted
		// account must not mint a fresh desktop session.
		return NextResponse.json({ error: "Account not found" }, { status: 404 });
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
			serverUrl: new URL(request.url).origin,
		},
		{ status: 200, headers: { "Cache-Control": "no-store" } },
	);
}
