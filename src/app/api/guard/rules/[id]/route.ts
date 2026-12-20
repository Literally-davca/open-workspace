import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { NO_STORE, checkMutationOrigin, requireGuardAdmin } from "@/lib/guard/http";
import { GuardError, removeGuardRule, updateGuardRuleFromInput } from "@/lib/guard/service";
import { getGuardRule } from "@/lib/guard/store";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const { id } = await context.params;
	const rule = await getGuardRule(auth.env.DB, id);
	if (!rule) return NextResponse.json({ error: "Rule not found" }, { status: 404 });
	return NextResponse.json({ rule }, NO_STORE);
}

/** Admin: replace a rule (full validated input, same shape as create). */
export async function PATCH(request: Request, context: Context) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await context.params;
	let body: unknown;
	try {
		body = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	try {
		const rule = await updateGuardRuleFromInput(auth.env, id, body);
		return NextResponse.json({ rule }, NO_STORE);
	} catch (error) {
		if (error instanceof GuardError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenGuard rule update failed", error);
		return NextResponse.json({ error: "The rule could not be updated" }, { status: 500 });
	}
}

export async function DELETE(request: Request, context: Context) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await context.params;
	try {
		await removeGuardRule(auth.env, id);
		return NextResponse.json({ ok: true }, NO_STORE);
	} catch (error) {
		if (error instanceof GuardError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenGuard rule delete failed", error);
		return NextResponse.json({ error: "The rule could not be deleted" }, { status: 500 });
	}
}
