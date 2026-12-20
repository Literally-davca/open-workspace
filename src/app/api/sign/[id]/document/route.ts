import { NextResponse } from "next/server";
import { loadSignRequestForUser } from "@/lib/sign/access";
import { requireSignUser } from "@/lib/sign/http";
import { readSignSourceBytes } from "@/lib/sign/service";

/** The snapshotted source PDF, for the owner or an internal signer. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const { id } = await context.params;
	const access = await loadSignRequestForUser(auth.env, auth.user!.id, id);
	if (!access) return NextResponse.json({ error: "Request not found" }, { status: 404 });
	try {
		const bytes = await readSignSourceBytes(auth.env, access.request);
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
