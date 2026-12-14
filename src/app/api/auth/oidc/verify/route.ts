import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getEnv } from "@/lib/cloudflare";
import { verifyOidcProvider } from "@/lib/auth/oidc";
import { readJsonBody } from "@/lib/http/request";
import { verifySetupToken } from "@/lib/setup/bootstrap-token";

const verifyOidcSchema = z.object({
	issuer: z.string().trim().url(),
});

/** Live OIDC discovery + JWKS verification (available during first-run setup or to admins). */
export async function POST(request: Request) {
	const env = getEnv();
	const hasAdmin = await hasAdminAccount(env);

	if (hasAdmin) {
		try {
			const user = await requireUser(env, request);
			if (user.role !== "admin") {
				return NextResponse.json({ error: "Forbidden" }, { status: 403 });
			}
		} catch {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
		}
	} else {
		const tokenCheck = verifySetupToken(env, request);
		if (!tokenCheck.ok) {
			return NextResponse.json({ error: tokenCheck.error }, { status: 401 });
		}
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = verifyOidcSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Provide a valid OIDC issuer URL" }, { status: 400 });
	}

	const result = await verifyOidcProvider(parsed.data.issuer);
	return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
