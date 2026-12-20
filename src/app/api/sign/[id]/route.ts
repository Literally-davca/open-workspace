import { NextResponse } from "next/server";
import { loadSignRequestForUser } from "@/lib/sign/access";
import { activeSignerIds, type SignMode } from "@/lib/sign/core";
import { NO_STORE, requireSignUser } from "@/lib/sign/http";
import { finalizeSignRequest, getSignOwner, serializeSignField, serializeSignRequest, serializeSignSigner } from "@/lib/sign/service";
import { listSignEvents } from "@/lib/sign/store";

/** Request detail for the owner or an internal signer. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const { id } = await context.params;
	let access = await loadSignRequestForUser(auth.env, auth.user!.id, id);
	if (!access) return NextResponse.json({ error: "Request not found" }, { status: 404 });
	// Retry finalisation when everyone signed but filing into Drive failed.
	if (access.request.status === "pending" && access.signers.length && access.signers.every((signer) => signer.status === "signed")) {
		try {
			await finalizeSignRequest(auth.env, access.request, await getSignOwner(auth.env, access.request.owner_id));
			access = (await loadSignRequestForUser(auth.env, auth.user!.id, id)) ?? access;
		} catch (error) {
			console.error("OpenSign finalize retry failed", { requestId: id, error });
		}
	}
	const active = activeSignerIds(
		access.signers.map((signer) => ({ id: signer.id, sortOrder: signer.sort_order, status: signer.status })),
		access.request.mode as SignMode,
	);
	const events = access.role === "owner" ? await listSignEvents(auth.env.DB, id) : [];
	return NextResponse.json(
		{
			request: serializeSignRequest(access.request),
			role: access.role,
			mySignerId: access.mySigner?.id ?? null,
			signers: access.signers.map((signer) => serializeSignSigner(signer, active)),
			fields: access.fields.map((field) => serializeSignField(field, access.role === "owner")),
			events: events.map((event) => ({
				seq: event.seq,
				kind: event.kind,
				actor: event.actor,
				detail: event.detail,
				hash: event.hash,
				createdAt: event.created_at,
			})),
		},
		NO_STORE,
	);
}
