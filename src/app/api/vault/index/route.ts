import { NextResponse } from "next/server";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { runVaultIndex } from "@/lib/vault/service";

/** Runs one index capture pass over every enabled source. */
export async function POST(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const result = await runVaultIndex(auth.env, auth.user!.id);
	return NextResponse.json(result, NO_STORE);
}
