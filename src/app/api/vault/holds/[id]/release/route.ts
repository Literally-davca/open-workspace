import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { readJsonBody } from "@/lib/http/request";
import { NO_STORE, checkMutationOrigin, requireVaultAdmin } from "@/lib/vault/http";
import { getHold, releaseHold } from "@/lib/vault/store";

/** Releases a legal hold. The row stays for the audit trail. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const existing = await getHold(auth.env.DB, id);
	if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
	if (existing.released_at !== null) {
		return NextResponse.json({ error: "Hold is already released" }, { status: 409 });
	}
	let releaseReason = "";
	try {
		const body = await readJsonBody<{ releaseReason?: unknown }>(request, 8 * 1024);
		if (typeof body?.releaseReason === "string") releaseReason = body.releaseReason.trim().slice(0, 1000);
	} catch {
		// Empty body is fine; the release itself is audited either way.
	}
	const hold = await releaseHold(auth.env.DB, id, auth.user!.id, releaseReason, Date.now());
	await recordAudit(auth.env, {
		actorUserId: auth.user!.id,
		targetUserId: existing.user_id,
		action: "vault.hold_released",
		metadata: { holdId: id, source: existing.source },
		request,
	});
	return NextResponse.json({ hold }, NO_STORE);
}
