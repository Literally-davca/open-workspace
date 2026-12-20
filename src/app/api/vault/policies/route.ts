import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { readJsonBody } from "@/lib/http/request";
import { validatePolicyInput } from "@/lib/vault/core";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { getPolicies } from "@/lib/vault/service";
import { savePolicy } from "@/lib/vault/store";

export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	return NextResponse.json({ policies: await getPolicies(auth.env.DB) }, NO_STORE);
}

/** Updates one source's retention policy. */
export async function PUT(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: unknown;
	try {
		body = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
	}
	const parsed = validatePolicyInput(body);
	if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
	await savePolicy(auth.env.DB, parsed.policy, auth.user!.id, Date.now());
	await recordAudit(auth.env, {
		actorUserId: auth.user!.id,
		action: "vault.policy_updated",
		metadata: {
			source: parsed.policy.source,
			enabled: parsed.policy.enabled,
			retentionDays: parsed.policy.retentionDays ?? 0,
		},
		request,
	});
	return NextResponse.json({ policies: await getPolicies(auth.env.DB) }, NO_STORE);
}
