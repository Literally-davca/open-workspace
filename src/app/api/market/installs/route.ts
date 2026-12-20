import { NextResponse } from "next/server";
import { NO_STORE, checkMutationOrigin, marketErrorResponse, requireMarketAdmin } from "@/lib/market/http";
import { installAddon, setInstallEnabled, uninstallAddon, type InstallInput } from "@/lib/market/service";

async function readBody(request: Request): Promise<Record<string, unknown>> {
	try {
		const body = (await request.json()) as unknown;
		return body && typeof body === "object" && !Array.isArray(body)
			? (body as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

/**
 * Install an add-on (admin only). Body: { addonId, grantedScopes?,
 * approveWrite?, mailboxIds?, issueToken?, stepUpToken? }. Granted scopes
 * default to the declared read-only ones; write scopes need approveWrite.
 * The token, when issued, is in the response exactly once.
 */
export async function POST(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const body = (await readBody(request)) as InstallInput;
	try {
		const result = await installAddon(auth.env, auth.user!, request, body);
		return NextResponse.json(result, { status: 201, ...NO_STORE });
	} catch (error) {
		return marketErrorResponse(error);
	}
}

/** Enable/disable an install. Disabling revokes its token. Admin only. */
export async function PATCH(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const body = await readBody(request);
	if (typeof body.enabled !== "boolean") {
		return NextResponse.json({ error: "enabled must be true or false" }, { status: 400, ...NO_STORE });
	}
	try {
		const install = await setInstallEnabled(auth.env, body.installId, body.enabled);
		return NextResponse.json({ install }, NO_STORE);
	} catch (error) {
		return marketErrorResponse(error);
	}
}

/** Uninstall (revokes the token first). Admin only. */
export async function DELETE(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const id = new URL(request.url).searchParams.get("id") ?? "";
	try {
		await uninstallAddon(auth.env, id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (error) {
		return marketErrorResponse(error);
	}
}
