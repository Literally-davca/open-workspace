import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { readJsonBody } from "@/lib/http/request";
import { hasVerifiedGrant, resolvePublicSigner } from "@/lib/sign/access";
import { NO_STORE, requireSignModule } from "@/lib/sign/http";
import { SignError, declineAsSigner, signAsSigner } from "@/lib/sign/service";

/** External signer signs or declines (live token + verified e-mail code). */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const gate = await requireSignModule();
	if (gate.error) return gate.error;
	const { token } = await context.params;
	const access = await resolvePublicSigner(gate.env, token);
	if (!access) return NextResponse.json({ error: "This signing link is not available" }, { status: 404 });
	if (!(await hasVerifiedGrant(request, access.signer))) {
		return NextResponse.json({ error: "Verify the e-mail code first" }, { status: 403 });
	}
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
				gate.env,
				access.request,
				access.signer,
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
		const result = await signAsSigner(gate.env, access.request, access.signer, values, meta, request);
		return NextResponse.json({ ok: true, status: result.requestStatus }, NO_STORE);
	} catch (error) {
		if (error instanceof SignError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenSign external sign failed", error);
		return NextResponse.json({ error: "Signing failed" }, { status: 500 });
	}
}
