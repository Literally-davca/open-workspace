import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { readJsonBody } from "@/lib/http/request";
import { validateHoldInput } from "@/lib/vault/core";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { insertHold, listHolds } from "@/lib/vault/store";

export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const holds = await listHolds(auth.env.DB);
	return NextResponse.json({ holds }, NO_STORE);
}

/** Places a legal hold. Audited; enforcement is in lib/vault/holds.ts. */
export async function POST(request: Request) {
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
	const parsed = validateHoldInput(body);
	if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
	if (parsed.hold.userId) {
		const user = await auth.env.DB
			.prepare("SELECT id FROM users WHERE id = ? LIMIT 1")
			.bind(parsed.hold.userId)
			.first<{ id: string }>()
			.catch(() => null);
		if (!user) return NextResponse.json({ error: "Unknown user" }, { status: 400 });
	}
	const hold = await insertHold(auth.env.DB, parsed.hold, auth.user!.id, Date.now());
	await recordAudit(auth.env, {
		actorUserId: auth.user!.id,
		targetUserId: parsed.hold.userId,
		action: "vault.hold_created",
		metadata: { holdId: hold.id, source: parsed.hold.source, itemId: parsed.hold.itemId ?? "" },
		request,
	});
	return NextResponse.json({ hold }, { status: 201, ...NO_STORE });
}
