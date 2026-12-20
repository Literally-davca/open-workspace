import { NextResponse } from "next/server";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { purgeRetention } from "@/lib/vault/service";

/**
 * Explicit admin purge of expired items. This is the only retention
 * deletion path — there is no automatic purge — and held items are
 * never touched.
 */
export async function POST(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const result = await purgeRetention(auth.env, auth.user!.id);
	return NextResponse.json(result, NO_STORE);
}
