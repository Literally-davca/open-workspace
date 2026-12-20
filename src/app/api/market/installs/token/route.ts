import { NextResponse } from "next/server";
import { NO_STORE, checkMutationOrigin, marketErrorResponse, requireMarketAdmin } from "@/lib/market/http";
import { issueInstallToken, revokeInstallToken, type InstallInput } from "@/lib/market/service";

/**
 * Issue or rotate an install's token (admin only). Body: { installId,
 * grantedScopes?, approveWrite?, mailboxIds?, stepUpToken? }. Rotating
 * revokes the previous token; the new plaintext is returned exactly once.
 */
export async function POST(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: InstallInput & { installId?: unknown } = {};
	try {
		const parsed = (await request.json()) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			body = parsed as InstallInput & { installId?: unknown };
		}
	} catch {
		// Falls through to the install lookup, which 404s without an id.
	}
	try {
		const result = await issueInstallToken(auth.env, auth.user!, request, body);
		return NextResponse.json(result, NO_STORE);
	} catch (error) {
		return marketErrorResponse(error);
	}
}

/** Revoke an install's token without uninstalling. Admin only. */
export async function DELETE(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const id = new URL(request.url).searchParams.get("id") ?? "";
	try {
		const install = await revokeInstallToken(auth.env, id);
		return NextResponse.json({ install }, NO_STORE);
	} catch (error) {
		return marketErrorResponse(error);
	}
}
