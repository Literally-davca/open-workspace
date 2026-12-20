import { NextResponse } from "next/server";
import { MARKET_MANIFEST_MAX_BYTES } from "@/lib/market/core";
import { NO_STORE, checkMutationOrigin, marketErrorResponse, requireMarketAdmin } from "@/lib/market/http";
import { registerPrivateAddon, removePrivateAddon } from "@/lib/market/service";

/** Register a private add-on from its manifest JSON. Admin only. */
export async function POST(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const text = await request.text();
	if (text.length > MARKET_MANIFEST_MAX_BYTES) {
		return NextResponse.json({ error: "Manifest is too large" }, { status: 413, ...NO_STORE });
	}
	let body: unknown;
	try {
		body = JSON.parse(text) as unknown;
	} catch {
		return NextResponse.json({ error: "Manifest must be valid JSON" }, { status: 400, ...NO_STORE });
	}
	// Accept both the manifest itself and { manifest: {…} }.
	const manifest =
		body && typeof body === "object" && !Array.isArray(body) && "manifest" in body
			? (body as { manifest: unknown }).manifest
			: body;
	try {
		const addon = await registerPrivateAddon(auth.env, auth.user!, manifest);
		return NextResponse.json({ addon }, { status: 201, ...NO_STORE });
	} catch (error) {
		return marketErrorResponse(error);
	}
}

/** Remove a private add-on (must be uninstalled first). Admin only. */
export async function DELETE(request: Request) {
	const auth = await requireMarketAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const id = new URL(request.url).searchParams.get("id") ?? "";
	try {
		await removePrivateAddon(auth.env, id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (error) {
		return marketErrorResponse(error);
	}
}
