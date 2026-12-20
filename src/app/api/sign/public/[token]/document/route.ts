import { NextResponse } from "next/server";
import { hasVerifiedGrant, resolvePublicSigner } from "@/lib/sign/access";
import { requireSignModule } from "@/lib/sign/http";
import { readSignSourceBytes } from "@/lib/sign/service";

/** The document, only after the e-mail code grant (never on the link alone). */
export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
	const gate = await requireSignModule();
	if (gate.error) return gate.error;
	const { token } = await context.params;
	const access = await resolvePublicSigner(gate.env, token);
	if (!access) return NextResponse.json({ error: "This signing link is not available" }, { status: 404 });
	if (!(await hasVerifiedGrant(request, access.signer))) {
		return NextResponse.json({ error: "Verify the e-mail code first" }, { status: 403 });
	}
	try {
		const bytes = await readSignSourceBytes(gate.env, access.request);
		return new Response(bytes as BodyInit, {
			headers: {
				"Content-Type": "application/pdf",
				"Content-Disposition": "inline",
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	} catch {
		return NextResponse.json({ error: "The document is no longer available" }, { status: 410 });
	}
}
