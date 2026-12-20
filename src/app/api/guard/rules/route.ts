import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { NO_STORE, checkMutationOrigin, requireGuardAdmin } from "@/lib/guard/http";
import { GuardError, createGuardRule } from "@/lib/guard/service";
import { listGuardRules } from "@/lib/guard/store";

/** Admin: list DLP rules. */
export async function GET(request: Request) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	return NextResponse.json({ rules: await listGuardRules(auth.env.DB) }, NO_STORE);
}

/** Admin: create a rule (action defaults to monitor). */
export async function POST(request: Request) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: unknown;
	try {
		body = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	try {
		const rule = await createGuardRule(auth.env, { id: auth.user!.id, email: auth.user!.email }, body);
		return NextResponse.json({ rule }, { status: 201, ...NO_STORE });
	} catch (error) {
		if (error instanceof GuardError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenGuard rule create failed", error);
		return NextResponse.json({ error: "The rule could not be created" }, { status: 500 });
	}
}
