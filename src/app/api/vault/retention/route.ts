import { NextResponse } from "next/server";
import { NO_STORE, requireVaultAdmin } from "@/lib/vault/http";
import { listRetentionCandidates } from "@/lib/vault/service";

/** Dry-run: items past retention (held items excluded). Deletes nothing. */
export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const candidates = await listRetentionCandidates(auth.env.DB);
	return NextResponse.json({ candidates }, NO_STORE);
}
