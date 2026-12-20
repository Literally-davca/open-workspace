import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { readJsonBody } from "@/lib/http/request";
import { loadSignRequestForUser } from "@/lib/sign/access";
import { NO_STORE, checkMutationOrigin, requireSignUser } from "@/lib/sign/http";
import { SignError, declineAsSigner, signAsSigner } from "@/lib/sign/service";

/** Internal signer signs or declines (bound workspace account only). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await context.params;
	const access = await loadSignRequestForUser(auth.env, auth.user!.id, id);
	if (!access || !access.mySigner) return NextResponse.json({ error: "Request not found" }, { status: 404 });

	let body: { action?: unknown; values?: unknown; reason?: unknown };
	try {
		body = await readJsonBody(request, 4 * 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const meta = { ip: getClientIp(request), userAgent: request.headers.get("user-agent") };
	try {
		if (body.action === "decline") {
			await declineAsSigner(
				auth.env,
				access.request,
				access.mySigner,
				typeof body.reason === "string" ? body.reason : "",
				meta,
				request,
			);
			return NextResponse.json({ ok: true, status: "declined" }, NO_STORE);
		}
		const values =
			body.values && typeof body.values === "object" && !Array.isArray(body.values)
				? (body.values as Record<string, unknown>)
				: {};
		const result = await signAsSigner(auth.env, access.request, access.mySigner, values, meta, request);
		return NextResponse.json({ ok: true, status: result.requestStatus }, NO_STORE);
	} catch (error) {
		if (error instanceof SignError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenSign internal sign failed", error);
		return NextResponse.json({ error: "Signing failed" }, { status: 500 });
	}
}
