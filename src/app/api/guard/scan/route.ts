import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { GUARD_MAX_SCAN_CHARS, type GuardScanScope } from "@/lib/guard/core";
import { NO_STORE, checkMutationOrigin, requireGuardAdmin } from "@/lib/guard/http";
import { scanGuardText } from "@/lib/guard/service";

const SCOPES = new Set(["mail", "drive", "chat", "forms"]);

/**
 * Signed-in test scan: evaluates text against the current rules and returns
 * masked findings. Records no incident — enforcement paths do that.
 */
export async function POST(request: Request) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: { text?: unknown; scope?: unknown };
	try {
		body = await readJsonBody(request, GUARD_MAX_SCAN_CHARS * 2);
	} catch {
		return NextResponse.json({ error: "Invalid or too large JSON body" }, { status: 400 });
	}
	if (typeof body.text !== "string") return NextResponse.json({ error: "text is required" }, { status: 400 });
	const scope = (SCOPES.has(body.scope as string) ? body.scope : "mail") as GuardScanScope;
	const result = await scanGuardText(auth.env, {
		actor: { id: auth.user!.id, email: auth.user!.email },
		scope,
		text: body.text,
		record: false,
	});
	return NextResponse.json({ result }, NO_STORE);
}
