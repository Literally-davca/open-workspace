import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { readJsonBody } from "@/lib/http/request";
import { loadSignRequestForUser } from "@/lib/sign/access";
import { activeSignerIds, manualReminderAllowed, type SignMode } from "@/lib/sign/core";
import { NO_STORE, checkMutationOrigin, requireSignUser } from "@/lib/sign/http";
import { SignError, appendSignEvent, cancelSignRequest, inviteSignSigner } from "@/lib/sign/service";
import { updateSignSigner } from "@/lib/sign/store";

/**
 * Owner actions: remind (rotates the external link), resend link, revoke
 * link, cancel the whole request. Only the owner, only while pending.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await context.params;
	const access = await loadSignRequestForUser(auth.env, auth.user!.id, id);
	if (!access || access.role !== "owner") return NextResponse.json({ error: "Request not found" }, { status: 404 });

	let body: { action?: unknown; signerId?: unknown };
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const owner = { id: auth.user!.id, name: auth.user!.name, email: auth.user!.email };
	try {
		if (body.action === "cancel") {
			await cancelSignRequest(auth.env, access.request, owner, request);
			return NextResponse.json({ ok: true, status: "cancelled" }, NO_STORE);
		}
		if (access.request.status !== "pending") {
			return NextResponse.json({ error: "This request is no longer pending" }, { status: 409 });
		}
		const signer = access.signers.find((entry) => entry.id === body.signerId);
		if (!signer || signer.status !== "pending") {
			return NextResponse.json({ error: "Signer not found or already answered" }, { status: 404 });
		}
		if (body.action === "revoke-link") {
			if (signer.user_id) return NextResponse.json({ error: "Internal signers have no link to revoke" }, { status: 400 });
			await updateSignSigner(auth.env.DB, signer.id, {
				token_hash: null,
				token_revoked_at: Date.now(),
				code_hash: null,
				code_expires_at: null,
				code_attempts: 0,
			});
			await appendSignEvent(auth.env.DB, id, "link_revoked", owner.email, signer.email);
			await recordAudit(auth.env, {
				actorUserId: owner.id,
				action: "sign.link_revoked",
				metadata: { requestId: id, signerEmail: signer.email },
				request,
			});
			return NextResponse.json({ ok: true }, NO_STORE);
		}
		if (body.action === "remind" || body.action === "resend-link") {
			const active = activeSignerIds(
				access.signers.map((entry) => ({ id: entry.id, sortOrder: entry.sort_order, status: entry.status })),
				access.request.mode as SignMode,
			);
			if (!active.includes(signer.id)) {
				return NextResponse.json({ error: "It is not this signer's turn yet" }, { status: 409 });
			}
			if (body.action === "remind" && !manualReminderAllowed(signer.last_reminded_at, Date.now())) {
				return NextResponse.json({ error: "A reminder was sent very recently; wait a few minutes" }, { status: 429 });
			}
			const result = await inviteSignSigner(
				auth.env,
				access.request,
				signer,
				owner,
				body.action === "remind" ? "reminder" : "invite",
			);
			return NextResponse.json({ ok: true, sent: result.sent, link: result.link }, NO_STORE);
		}
		return NextResponse.json({ error: "Unknown action" }, { status: 400 });
	} catch (error) {
		if (error instanceof SignError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenSign action failed", error);
		return NextResponse.json({ error: "The action failed" }, { status: 500 });
	}
}
