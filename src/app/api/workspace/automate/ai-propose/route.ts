import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { proposeFlowFromDescription } from "@/lib/automate/ai";
import { NO_STORE, checkMutationOrigin, requireAutomateUser } from "@/lib/automate/http";

/**
 * Natural-language description → validated flow draft. Nothing is saved and
 * nothing is enabled here; the editor shows the draft for the owner to review,
 * adjust and only then save (disabled by default).
 */
export async function POST(request: Request) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: { description?: unknown; locale?: unknown };
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const description = typeof body.description === "string" ? body.description : "";
	if (!description.trim()) return NextResponse.json({ error: "Describe the flow first" }, { status: 400 });
	try {
		const proposal = await proposeFlowFromDescription(
			auth.env,
			description,
			typeof body.locale === "string" ? body.locale.slice(0, 10) : undefined,
		);
		return NextResponse.json({ name: proposal.name, definition: proposal.definition }, NO_STORE);
	} catch (error) {
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "AI proposal failed" },
			{ status: 502 },
		);
	}
}
