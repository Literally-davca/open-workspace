import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { expectedRequestOrigin } from "@/lib/auth/origin";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { readFormDataBody } from "@/lib/http/request";
import { SIGN_MAX_PDF_BYTES, activeSignerIds, validateCreateSignRequest, type SignMode } from "@/lib/sign/core";
import { NO_STORE, checkMutationOrigin, requireSignUser } from "@/lib/sign/http";
import { SignError, createSignRequest, serializeSignRequest } from "@/lib/sign/service";
import { listReceivedSignRequests, listSentSignRequests, listSignSigners } from "@/lib/sign/store";

/** Sent + received requests for the overview, with signer progress. */
export async function GET(request: Request) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const user = auth.user!;
	const [sent, received] = await Promise.all([
		listSentSignRequests(auth.env.DB, user.id),
		listReceivedSignRequests(auth.env.DB, user.id),
	]);
	const withProgress = async (rows: typeof sent) =>
		Promise.all(
			rows.map(async (row) => {
				const signers = await listSignSigners(auth.env.DB, row.id);
				return {
					...serializeSignRequest(row),
					signerCount: signers.length,
					signedCount: signers.filter((signer) => signer.status === "signed").length,
					signers: signers.map((signer) => ({ name: signer.name, email: signer.email, status: signer.status })),
				};
			}),
		);
	const receivedRows = await Promise.all(
		received.map(async (row) => {
			const signers = await listSignSigners(auth.env.DB, row.id);
			const active = activeSignerIds(
				signers.map((signer) => ({ id: signer.id, sortOrder: signer.sort_order, status: signer.status })),
				row.mode as SignMode,
			);
			return {
				...serializeSignRequest(row),
				myStatus: row.signer_status,
				myTurn: active.includes(row.signer_id),
				signerCount: signers.length,
				signedCount: signers.filter((signer) => signer.status === "signed").length,
			};
		}),
	);
	return NextResponse.json({ sent: await withProgress(sent), received: receivedRows }, NO_STORE);
}

/**
 * Creates a request. Multipart: `payload` (JSON: title/message/mode/
 * expiresInDays/reminderDays/signers/fields + sourceDriveItemId) and an
 * optional `file` PDF upload when no Drive item is chosen. The document is
 * snapshotted, so later Drive edits cannot change what signers see.
 */
export async function POST(request: Request) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const user = auth.user!;
	const env = auth.env;

	let form: FormData;
	try {
		form = await readFormDataBody(request, SIGN_MAX_PDF_BYTES + 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "The PDF is too large (at most 50 MB)" }, { status: 413 });
	}
	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(String(form.get("payload") ?? "{}")) as Record<string, unknown>;
	} catch {
		return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
	}
	const validated = validateCreateSignRequest(payload);
	if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: 400 });

	try {
		let bytes: Uint8Array;
		let name: string;
		let driveItemId: string | null = null;
		const file = form.get("file");
		if (file instanceof File && file.size > 0) {
			if (file.size > SIGN_MAX_PDF_BYTES) return NextResponse.json({ error: "The PDF is too large (at most 50 MB)" }, { status: 413 });
			bytes = new Uint8Array(await file.arrayBuffer());
			name = file.name || "document.pdf";
		} else if (typeof payload.sourceDriveItemId === "string" && payload.sourceDriveItemId) {
			const item = await getDriveItem(getDb(env), payload.sourceDriveItemId);
			// Same answer for missing and not-yours: ids cannot be probed.
			if (!item || item.kind !== "file" || !(await getDriveRole(getDb(env), user.id, item))) {
				return NextResponse.json({ error: "Document not found" }, { status: 404 });
			}
			if (item.contentType !== "application/pdf" && !item.name.toLowerCase().endsWith(".pdf")) {
				return NextResponse.json({ error: "Only PDF documents can be sent for signature" }, { status: 400 });
			}
			if (Number(item.size) > SIGN_MAX_PDF_BYTES) {
				return NextResponse.json({ error: "The PDF is too large (at most 50 MB)" }, { status: 413 });
			}
			if (!item.r2Key) return NextResponse.json({ error: "Document not found" }, { status: 404 });
			const object = await env.BUCKET.get(item.r2Key);
			if (!object) return NextResponse.json({ error: "Document not found" }, { status: 404 });
			bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
			name = item.name;
			driveItemId = item.id;
		} else {
			return NextResponse.json({ error: "Choose a PDF from Drive or upload one" }, { status: 400 });
		}

		const created = await createSignRequest(
			env,
			{ id: user.id, name: user.name, email: user.email },
			validated.value,
			{ bytes, name, driveItemId },
			expectedRequestOrigin(request),
			request,
		);
		return NextResponse.json(
			{
				request: serializeSignRequest(created.request),
				invitations: created.invitations,
				mailFailed: created.invitations.some((invitation) => !invitation.sent),
			},
			{ status: 201, ...NO_STORE },
		);
	} catch (error) {
		if (error instanceof SignError) return NextResponse.json({ error: error.message }, { status: error.status });
		console.error("OpenSign create failed", error);
		return NextResponse.json({ error: "The request could not be created" }, { status: 500 });
	}
}
