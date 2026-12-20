import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { openConfidentialMessage } from "@/lib/email/wave1";
import { readJsonBody } from "@/lib/http/request";

type Params = { params: Promise<{ id: string }> };

const openSchema = z.object({ code: z.string().trim().min(4).max(32) });

/**
 * Public endpoint for confidential-mode links: the unguessable id plus the
 * 6-digit access code (shared out of band) unlock the stored body until it
 * expires or the sender revokes it. No account is needed.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = openSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Access code is required" }, { status: 400 });

	const result = await openConfidentialMessage(env.DB, id, parsed.data.code);
	if (!result.ok) {
		const status = result.reason === "bad_code" ? 403 : result.reason === "not_found" ? 404 : 410;
		return NextResponse.json({ error: result.reason }, { status, headers: { "Cache-Control": "no-store" } });
	}
	return NextResponse.json(
		{ subject: result.subject, html: result.html, text: result.text, expiresAt: result.expiresAt },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
