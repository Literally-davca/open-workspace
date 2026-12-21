/*
 * OpenSign service layer: creates requests from a Drive/uploaded PDF
 * snapshot, invites signers (internal accounts in-app + e-mail, external
 * signers via a hashed-token link plus an e-mailed code), records signatures,
 * and on completion stamps + locks the PDF, appends the certificate and
 * files both into the sender's Drive.
 *
 * Every state change appends to the hash-chained event log
 * (ep_sign_events) and to the admin audit log. Mail goes through the system
 * sender, so OpenSign works without OpenMail enabled (a configured system
 * sender is still required for external signers).
 */

import { getDb } from "@/db";
import { recordAudit } from "@/lib/audit/audit-log";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { sendSystemEmail } from "@/lib/email/system-mail";
import { newId } from "@/lib/ids";
import {
	activeSignerIds,
	canTransitionRequest,
	computeEventHash,
	generateSignToken,
	genesisHash,
	hashSignToken,
	isRequestExpired,
	isSignerTurn,
	requestOutcomeAfter,
	SIGN_MAX_PAGES,
	sha256HexBytes,
	validateFieldValues,
	type CreateSignRequestInput,
	type SignFieldValue,
	type SignMode,
	type StoredSignField,
} from "./core";
import { finalizeSignedPdf, inspectSignPdf, type CertificateData, type StampField } from "./pdf";
import {
	getSignRequest,
	insertSignEvent,
	insertSignField,
	insertSignRequest,
	insertSignSigner,
	lastSignEvent,
	listSignEvents,
	listSignFields,
	listSignSigners,
	setSignFieldValue,
	updateSignRequestStatus,
	updateSignSigner,
	type SignFieldRow,
	type SignRequestRow,
	type SignSignerRow,
} from "./store";

type Db = CloudflareEnv["DB"];
export type SignActor = { id: string; name: string; email: string };

export class SignError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

/* ------------------------------------------------------------------- events */

export async function appendSignEvent(
	db: Db,
	requestId: string,
	kind: string,
	actor: string,
	detail: string,
	now = Date.now(),
): Promise<void> {
	const last = await lastSignEvent(db, requestId);
	const seq = (last?.seq ?? 0) + 1;
	const prevHash = last?.hash ?? (await genesisHash(requestId));
	const hash = await computeEventHash(prevHash, { seq, kind, actor, detail, createdAt: now });
	await insertSignEvent(db, {
		id: newId("sgne"),
		request_id: requestId,
		seq,
		kind,
		actor: actor.slice(0, 320),
		detail: detail.slice(0, 500),
		prev_hash: prevHash,
		hash,
		created_at: now,
	});
}

/* ---------------------------------------------------------------------- DTO */

export function serializeSignRequest(row: SignRequestRow) {
	return {
		id: row.id,
		ownerId: row.owner_id,
		title: row.title,
		message: row.message,
		mode: row.mode,
		status: row.status,
		sourceName: row.source_name,
		sourceDriveItemId: row.source_drive_item_id,
		sourceSha256: row.source_sha256,
		pageCount: row.page_count,
		signedDriveItemId: row.signed_drive_item_id,
		certificateDriveItemId: row.certificate_drive_item_id,
		signedSha256: row.signed_sha256,
		reminderDays: row.reminder_days,
		expiresAt: row.expires_at,
		createdAt: row.created_at,
		completedAt: row.completed_at,
	};
}

export function serializeSignSigner(row: SignSignerRow, activeIds: string[]) {
	return {
		id: row.id,
		sortOrder: row.sort_order,
		name: row.name,
		email: row.email,
		internal: !!row.user_id,
		status: row.status,
		active: activeIds.includes(row.id),
		invitedAt: row.invited_at,
		lastRemindedAt: row.last_reminded_at,
		reminderCount: row.reminder_count,
		viewedAt: row.viewed_at,
		signedAt: row.signed_at,
		declinedAt: row.declined_at,
		declineReason: row.decline_reason,
		signatureKind: row.signature_kind,
		linkRevoked: !row.user_id && row.status === "pending" && !row.token_hash,
	};
}

export function serializeSignField(row: SignFieldRow, includeValue = false) {
	const base = {
		id: row.id,
		signerId: row.signer_id,
		type: row.type,
		page: row.page,
		x: row.x,
		y: row.y,
		w: row.w,
		h: row.h,
		required: row.required === 1,
		label: row.label,
	};
	if (!includeValue) return base;
	let value: SignFieldValue | null = null;
	try {
		value = row.value_json ? (JSON.parse(row.value_json) as SignFieldValue) : null;
	} catch {
		value = null;
	}
	// Signature images stay server-side; the UI only needs text/checkbox state.
	if (value?.pngBase64) value = { ...value, pngBase64: undefined };
	return { ...base, value };
}

/* --------------------------------------------------------------------- mail */

function signLink(origin: string, token: string): string {
	return `${origin.replace(/\/+$/, "")}/sign-doc/${token}`;
}

async function mailSigner(
	env: CloudflareEnv,
	request: SignRequestRow,
	signer: SignSignerRow,
	owner: SignActor,
	kind: "invite" | "reminder",
	token: string | null,
): Promise<boolean> {
	const origin = request.origin;
	const link = signer.user_id
		? `${origin.replace(/\/+$/, "")}/sign/${request.id}`
		: token
			? signLink(origin, token)
			: null;
	if (!link) return false;
	const subject =
		kind === "reminder"
			? `Reminder: please sign "${request.title}"`
			: `${owner.name} asks you to sign "${request.title}"`;
	const lines = [
		`Hello ${signer.name},`,
		"",
		kind === "reminder"
			? `This is a reminder that "${request.title}" is still waiting for your signature.`
			: `${owner.name} (${owner.email}) asks you to sign "${request.title}" with OpenSign.`,
		...(request.message ? ["", request.message] : []),
		"",
		`Open the document and sign here: ${link}`,
		...(signer.user_id
			? ["Sign in with your workspace account to review and sign."]
			: [
					"For your security, opening the link asks for a 6-digit code that we e-mail to this address.",
					kind === "reminder" ? "Please use this newest link; earlier links no longer work." : "",
			  ]),
		"",
		`This request expires on ${new Date(request.expires_at).toISOString().slice(0, 10)}.`,
		"This is a simple electronic signature, not a qualified signature under eIDAS.",
	].filter((line) => line !== "");
	try {
		return await sendSystemEmail(env, {
			to: signer.email,
			subject,
			text: lines.join("\n"),
			html: lines.map((line) => `<p>${line.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).join(""),
		});
	} catch (error) {
		console.error("OpenSign mail failed", { requestId: request.id, signerId: signer.id, error });
		return false;
	}
}

async function mailOwner(env: CloudflareEnv, request: SignRequestRow, owner: SignActor, subject: string, text: string): Promise<void> {
	try {
		await sendSystemEmail(env, { to: owner.email, subject, text });
	} catch (error) {
		console.error("OpenSign owner mail failed", { requestId: request.id, error });
	}
}

export async function getSignOwner(env: CloudflareEnv, ownerId: string): Promise<SignActor> {
	const row = await env.DB.prepare("SELECT id, name, email FROM users WHERE id = ? LIMIT 1")
		.bind(ownerId)
		.first<{ id: string; name: string; email: string }>()
		.catch(() => null);
	return row ?? { id: ownerId, name: "OpenSign", email: "" };
}

/**
 * Invites (or reminds) one signer whose turn it is. External signers get a
 * fresh token every time — only its hash is stored, so a reminder cannot
 * reuse the old link; rotating also revokes any leaked earlier link.
 * Returns the link for external signers so the owner can pass it on when
 * mail is unavailable.
 */
export async function inviteSignSigner(
	env: CloudflareEnv,
	request: SignRequestRow,
	signer: SignSignerRow,
	owner: SignActor,
	kind: "invite" | "reminder",
	now = Date.now(),
): Promise<{ sent: boolean; link: string | null }> {
	let token: string | null = null;
	if (!signer.user_id) {
		token = generateSignToken();
		await updateSignSigner(env.DB, signer.id, {
			token_hash: await hashSignToken(token),
			token_revoked_at: null,
			code_hash: null,
			code_expires_at: null,
			code_attempts: 0,
		});
	}
	const sent = await mailSigner(env, request, signer, owner, kind, token);
	await updateSignSigner(env.DB, signer.id, {
		invited_at: signer.invited_at ?? now,
		...(kind === "reminder" ? { last_reminded_at: now, reminder_count: signer.reminder_count + 1 } : {}),
	});
	await appendSignEvent(
		env.DB,
		request.id,
		kind === "reminder" ? "reminded" : "invited",
		signer.email,
		sent ? "e-mail sent" : "e-mail could not be sent",
		now,
	);
	return { sent, link: token ? signLink(request.origin, token) : null };
}

/** Invites every signer whose turn it is and who has not been invited yet. */
async function inviteActiveSigners(
	env: CloudflareEnv,
	request: SignRequestRow,
	owner: SignActor,
): Promise<{ signerId: string; email: string; sent: boolean; link: string | null }[]> {
	const signers = await listSignSigners(env.DB, request.id);
	const active = activeSignerIds(
		signers.map((signer) => ({ id: signer.id, sortOrder: signer.sort_order, status: signer.status })),
		request.mode as SignMode,
	);
	const results: { signerId: string; email: string; sent: boolean; link: string | null }[] = [];
	for (const signer of signers) {
		if (!active.includes(signer.id) || signer.invited_at) continue;
		const result = await inviteSignSigner(env, request, signer, owner, "invite");
		results.push({ signerId: signer.id, email: signer.email, ...result });
	}
	return results;
}

/* ------------------------------------------------------------------- create */

export type CreateSignSource = { bytes: Uint8Array; name: string; driveItemId: string | null };

export async function createSignRequest(
	env: CloudflareEnv,
	owner: SignActor,
	input: CreateSignRequestInput,
	source: CreateSignSource,
	origin: string,
	request?: Request,
): Promise<{ request: SignRequestRow; invitations: { signerId: string; email: string; sent: boolean; link: string | null }[] }> {
	const { pageCount } = await inspectSignPdf(source.bytes);
	if (pageCount > SIGN_MAX_PAGES) throw new SignError(`The PDF has too many pages (at most ${SIGN_MAX_PAGES})`);
	for (const field of input.fields) {
		if (field.page > pageCount) throw new SignError("A field is placed on a page that does not exist");
	}
	const now = Date.now();
	const requestId = newId("sgn");
	const sourceKey = `sign/${requestId}/source.pdf`;
	const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const stored = shouldEncryptDriveForUser(policy, owner.id) ? encryptDriveBytes(source.bytes, env) : source.bytes;
	await env.BUCKET.put(sourceKey, stored, { httpMetadata: { contentType: "application/pdf" } });

	const row: SignRequestRow = {
		id: requestId,
		owner_id: owner.id,
		title: input.title,
		message: input.message,
		mode: input.mode,
		status: "pending",
		source_drive_item_id: source.driveItemId,
		source_name: source.name.slice(0, 255),
		source_key: sourceKey,
		source_sha256: await sha256HexBytes(source.bytes),
		page_count: pageCount,
		signed_drive_item_id: null,
		certificate_drive_item_id: null,
		signed_sha256: null,
		origin,
		reminder_days: input.reminderDays,
		expires_at: now + input.expiresInDays * 86_400_000,
		created_at: now,
		updated_at: now,
		completed_at: null,
	};
	try {
		await insertSignRequest(env.DB, row);
		const signerIds: string[] = [];
		for (const [index, signer] of input.signers.entries()) {
			// An e-mail that belongs to a workspace account signs in-app; the
			// account is bound now so a later address change cannot hijack it.
			const account = await env.DB.prepare(
				"SELECT id FROM users WHERE lower(email) = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1",
			)
				.bind(signer.email)
				.first<{ id: string }>()
				.catch(() => null);
			const signerId = newId("sgns");
			signerIds.push(signerId);
			await insertSignSigner(env.DB, {
				id: signerId,
				request_id: requestId,
				sort_order: index,
				name: signer.name,
				email: signer.email,
				user_id: account?.id ?? null,
				status: "pending",
				token_hash: null,
				token_revoked_at: null,
				code_hash: null,
				code_expires_at: null,
				code_attempts: 0,
				invited_at: null,
				last_reminded_at: null,
				reminder_count: 0,
				viewed_at: null,
				signed_at: null,
				declined_at: null,
				decline_reason: null,
				signed_ip: null,
				signed_ua: null,
				signature_kind: null,
			});
		}
		for (const field of input.fields) {
			await insertSignField(env.DB, {
				id: newId("sgnf"),
				request_id: requestId,
				signer_id: signerIds[field.signerIndex],
				type: field.type,
				page: field.page,
				x: field.x,
				y: field.y,
				w: field.w,
				h: field.h,
				required: field.required ? 1 : 0,
				label: field.label,
				value_json: null,
			});
		}
	} catch (error) {
		await env.BUCKET.delete(sourceKey).catch(() => undefined);
		throw error;
	}
	await appendSignEvent(env.DB, requestId, "created", owner.email, `${input.signers.length} signer(s), ${input.mode}, source sha256 ${row.source_sha256.slice(0, 16)}…`, now);
	await recordAudit(env, {
		actorUserId: owner.id,
		action: "sign.request_created",
		metadata: { requestId, signers: input.signers.length, mode: input.mode },
		request,
	});
	const invitations = await inviteActiveSigners(env, row, owner);
	return { request: row, invitations };
}

/* ------------------------------------------------------------------ reading */

export async function readSignSourceBytes(env: CloudflareEnv, request: SignRequestRow): Promise<Uint8Array> {
	const object = await env.BUCKET.get(request.source_key);
	if (!object) throw new SignError("The document is no longer available", 410);
	return decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
}

/** Expires a pending request past its deadline (revoking external links). */
export async function expireSignRequestIfDue(env: CloudflareEnv, request: SignRequestRow, now = Date.now()): Promise<SignRequestRow> {
	if (!isRequestExpired(request.status, request.expires_at, now)) return request;
	if (!canTransitionRequest(request.status, "expired")) return request;
	const changed = await updateSignRequestStatus(env.DB, request.id, "pending", "expired", now);
	if (!changed) return (await getSignRequest(env.DB, request.id)) ?? request;
	const signers = await listSignSigners(env.DB, request.id);
	for (const signer of signers) {
		if (signer.status === "pending") {
			await updateSignSigner(env.DB, signer.id, { status: "cancelled", token_hash: null, code_hash: null }, "pending");
		}
	}
	await appendSignEvent(env.DB, request.id, "expired", "system", "deadline passed", now);
	await recordAudit(env, { actorUserId: request.owner_id, action: "sign.request_expired", metadata: { requestId: request.id } });
	return { ...request, status: "expired", updated_at: now };
}

/* ------------------------------------------------------------ sign / decline */

export type SignMeta = { ip: string | null; userAgent: string | null };

/**
 * Records one signer's signature. Re-checks everything at write time
 * (request pending + unexpired, signer pending, their turn in sequential
 * mode) and claims the signer row conditionally, so a double submit or a
 * racing cancel cannot produce two signatures.
 */
export async function signAsSigner(
	env: CloudflareEnv,
	request: SignRequestRow,
	signer: SignSignerRow,
	rawValues: Record<string, unknown>,
	meta: SignMeta,
	httpRequest?: Request,
): Promise<{ requestStatus: string }> {
	const now = Date.now();
	const fresh = await expireSignRequestIfDue(env, request, now);
	if (fresh.status !== "pending") throw new SignError("This request is no longer open for signing", 409);
	const signers = await listSignSigners(env.DB, request.id);
	const me = signers.find((entry) => entry.id === signer.id);
	if (!me || me.status !== "pending") throw new SignError("You have already answered this request", 409);
	if (!isSignerTurn(signers.map((s) => ({ id: s.id, sortOrder: s.sort_order, status: s.status })), fresh.mode as SignMode, me.id)) {
		throw new SignError("It is not your turn to sign yet", 409);
	}
	const fields = (await listSignFields(env.DB, request.id)).filter((field) => field.signer_id === me.id);
	const stored: StoredSignField[] = fields.map((field) => ({
		id: field.id,
		signerIndex: me.sort_order,
		type: field.type as StoredSignField["type"],
		page: field.page,
		x: field.x,
		y: field.y,
		w: field.w,
		h: field.h,
		required: field.required === 1,
		label: field.label,
	}));
	const validated = validateFieldValues(stored, rawValues);
	if (!validated.ok) throw new SignError(validated.error);
	const signatureKind = Object.values(validated.value).find((value) => value.kind)?.kind ?? "drawn";

	const claimed = await updateSignSigner(
		env.DB,
		me.id,
		{
			status: "signed",
			signed_at: now,
			signed_ip: meta.ip,
			signed_ua: meta.userAgent?.slice(0, 500) ?? null,
			signature_kind: signatureKind,
			token_hash: null,
			code_hash: null,
		},
		"pending",
	);
	if (!claimed) throw new SignError("You have already answered this request", 409);
	for (const field of fields) {
		await setSignFieldValue(env.DB, field.id, JSON.stringify(validated.value[field.id] ?? {}));
	}
	await appendSignEvent(
		env.DB,
		request.id,
		"signed",
		me.email,
		`${signatureKind} signature${meta.ip ? ` from ${meta.ip}` : ""}`,
		now,
	);
	await recordAudit(env, {
		actorUserId: me.user_id,
		action: "sign.signed",
		metadata: { requestId: request.id, signerEmail: me.email, kind: signatureKind },
		request: httpRequest,
	});

	const after = await listSignSigners(env.DB, request.id);
	const outcome = requestOutcomeAfter(after.map((s) => ({ id: s.id, sortOrder: s.sort_order, status: s.status })));
	const owner = await getSignOwner(env, fresh.owner_id);
	if (outcome === "completed") {
		await finalizeSignRequest(env, fresh, owner);
		return { requestStatus: "completed" };
	}
	await inviteActiveSigners(env, fresh, owner);
	if (owner.email) {
		await mailOwner(
			env,
			fresh,
			owner,
			`${me.name} signed "${fresh.title}"`,
			`${me.name} (${me.email}) signed "${fresh.title}".\n\nOpen OpenSign to see the status: ${fresh.origin.replace(/\/+$/, "")}/sign/${fresh.id}`,
		);
	}
	return { requestStatus: "pending" };
}

export async function declineAsSigner(
	env: CloudflareEnv,
	request: SignRequestRow,
	signer: SignSignerRow,
	reason: string,
	meta: SignMeta,
	httpRequest?: Request,
): Promise<void> {
	const now = Date.now();
	const fresh = await expireSignRequestIfDue(env, request, now);
	if (fresh.status !== "pending") throw new SignError("This request is no longer open", 409);
	const claimed = await updateSignSigner(
		env.DB,
		signer.id,
		{
			status: "declined",
			declined_at: now,
			decline_reason: reason.trim().slice(0, 500) || null,
			signed_ip: meta.ip,
			signed_ua: meta.userAgent?.slice(0, 500) ?? null,
			token_hash: null,
			code_hash: null,
		},
		"pending",
	);
	if (!claimed) throw new SignError("You have already answered this request", 409);
	await appendSignEvent(env.DB, request.id, "declined", signer.email, reason.trim().slice(0, 200), now);
	await recordAudit(env, {
		actorUserId: signer.user_id,
		action: "sign.declined",
		metadata: { requestId: request.id, signerEmail: signer.email },
		request: httpRequest,
	});
	// One decline ends the request: nobody else may sign a refused document.
	await updateSignRequestStatus(env.DB, request.id, "pending", "declined", now);
	const signers = await listSignSigners(env.DB, request.id);
	for (const other of signers) {
		if (other.status === "pending") {
			await updateSignSigner(env.DB, other.id, { status: "cancelled", token_hash: null, code_hash: null }, "pending");
		}
	}
	const owner = await getSignOwner(env, fresh.owner_id);
	if (owner.email) {
		await mailOwner(
			env,
			fresh,
			owner,
			`${signer.name} declined "${fresh.title}"`,
			`${signer.name} (${signer.email}) declined to sign "${fresh.title}".${reason.trim() ? `\nReason: ${reason.trim()}` : ""}\n\n${fresh.origin.replace(/\/+$/, "")}/sign/${fresh.id}`,
		);
	}
}

export async function cancelSignRequest(env: CloudflareEnv, request: SignRequestRow, actor: SignActor, httpRequest?: Request): Promise<void> {
	const now = Date.now();
	if (!canTransitionRequest(request.status, "cancelled")) throw new SignError("Only a pending request can be cancelled", 409);
	const changed = await updateSignRequestStatus(env.DB, request.id, "pending", "cancelled", now);
	if (!changed) throw new SignError("Only a pending request can be cancelled", 409);
	const signers = await listSignSigners(env.DB, request.id);
	for (const signer of signers) {
		if (signer.status === "pending") {
			await updateSignSigner(env.DB, signer.id, { status: "cancelled", token_hash: null, code_hash: null }, "pending");
		}
	}
	await appendSignEvent(env.DB, request.id, "cancelled", actor.email, "", now);
	await recordAudit(env, {
		actorUserId: actor.id,
		action: "sign.request_cancelled",
		metadata: { requestId: request.id },
		request: httpRequest,
	});
}

/* ----------------------------------------------------------------- finalize */

async function savePdfToDrive(
	env: CloudflareEnv,
	ownerId: string,
	parentId: string | null,
	name: string,
	bytes: Uint8Array,
): Promise<string> {
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(getDb(env), ownerId)) + bytes.byteLength > limit) {
		throw new SignError("Not enough Drive storage left for the signed document", 413);
	}
	const itemId = newId("drv");
	const key = driveObjectKey(ownerId, itemId);
	const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const stored = shouldEncryptDriveForUser(policy, ownerId) ? encryptDriveBytes(bytes, env) : bytes;
	await env.BUCKET.put(key, stored, { httpMetadata: { contentType: "application/pdf" } });
	const nowSeconds = Math.floor(Date.now() / 1000);
	try {
		await env.DB.prepare(
			`INSERT INTO drive_items (id, owner_id, parent_id, kind, name, r2_key, size, content_type, revision, created_at, updated_at)
			 VALUES (?, ?, ?, 'file', ?, ?, ?, 'application/pdf', 0, ?, ?)`,
		)
			.bind(itemId, ownerId, parentId, normalizeDriveName(name) ?? "Signed document.pdf", key, bytes.byteLength, nowSeconds, nowSeconds)
			.run();
	} catch (error) {
		await env.BUCKET.delete(key).catch(() => undefined);
		throw error;
	}
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId,
		bytes: stored,
		contentType: "application/pdf",
		createdBy: ownerId,
		ownerId,
		message: "Signed with OpenSign",
	}).catch(() => null);
	return itemId;
}

/**
 * Everyone signed: stamp the fields, append the certificate, lock, and file
 * the signed PDF + certificate into the sender's Drive (next to the source
 * file when it came from Drive and still belongs to the sender).
 * Idempotent enough for retries: a request already completed is returned
 * as-is, and the status flip is conditional on still being pending.
 */
export async function finalizeSignRequest(env: CloudflareEnv, request: SignRequestRow, owner: SignActor): Promise<SignRequestRow> {
	const fresh = (await getSignRequest(env.DB, request.id)) ?? request;
	if (fresh.status === "completed") return fresh;
	const signers = await listSignSigners(env.DB, fresh.id);
	if (!signers.length || !signers.every((signer) => signer.status === "signed")) return fresh;

	const now = Date.now();
	// A retry after a failed Drive save must not append a second completion.
	const priorEvents = await listSignEvents(env.DB, fresh.id);
	if (priorEvents.at(-1)?.kind !== "completed") {
		await appendSignEvent(env.DB, fresh.id, "completed", "system", "all signers signed", now);
	}
	const events = await listSignEvents(env.DB, fresh.id);
	const fields = await listSignFields(env.DB, fresh.id);
	const signerById = new Map(signers.map((signer) => [signer.id, signer]));
	const stampFields: StampField[] = fields.map((field) => {
		const signer = signerById.get(field.signer_id);
		let value: SignFieldValue = {};
		try {
			value = field.value_json ? (JSON.parse(field.value_json) as SignFieldValue) : {};
		} catch {
			value = {};
		}
		return {
			type: field.type as StampField["type"],
			page: field.page,
			x: field.x,
			y: field.y,
			w: field.w,
			h: field.h,
			label: field.label,
			value,
			signerName: signer?.name ?? "",
			signedDateLabel: signer?.signed_at ? new Date(signer.signed_at).toISOString().slice(0, 10) : "",
		};
	});
	const cert: CertificateData = {
		requestId: fresh.id,
		title: fresh.title,
		senderName: owner.name,
		senderEmail: owner.email,
		mode: fresh.mode,
		createdAt: new Date(fresh.created_at).toISOString(),
		completedAt: new Date(now).toISOString(),
		sourceName: fresh.source_name,
		sourceSha256: fresh.source_sha256,
		signers: signers.map((signer) => ({
			name: signer.name,
			email: signer.email,
			status: signer.status,
			signedAt: signer.signed_at ? new Date(signer.signed_at).toISOString() : null,
			ip: signer.signed_ip,
			userAgent: signer.signed_ua,
			signatureKind: signer.signature_kind,
		})),
		events: events.map((event) => ({
			seq: event.seq,
			kind: event.kind,
			actor: event.actor,
			detail: event.detail,
			createdAt: new Date(event.created_at).toISOString(),
			hash: event.hash,
		})),
		chainTip: events.at(-1)?.hash ?? "",
	};
	const sourceBytes = await readSignSourceBytes(env, fresh);
	const { signedPdf, certificatePdf } = await finalizeSignedPdf(sourceBytes, stampFields, cert);
	const signedSha256 = await sha256HexBytes(signedPdf);

	let parentId: string | null = null;
	if (fresh.source_drive_item_id) {
		const source = await env.DB.prepare("SELECT parent_id, owner_id FROM drive_items WHERE id = ? LIMIT 1")
			.bind(fresh.source_drive_item_id)
			.first<{ parent_id: string | null; owner_id: string }>()
			.catch(() => null);
		if (source && source.owner_id === fresh.owner_id) parentId = source.parent_id;
	}
	const baseName = fresh.source_name.replace(/\.pdf$/i, "") || fresh.title;
	const signedDriveItemId = await savePdfToDrive(env, fresh.owner_id, parentId, `${baseName} (signed).pdf`, signedPdf);
	const certificateDriveItemId = await savePdfToDrive(env, fresh.owner_id, parentId, `${baseName} (certificate).pdf`, certificatePdf);

	const changed = await updateSignRequestStatus(env.DB, fresh.id, "pending", "completed", now, {
		completedAt: now,
		signedDriveItemId,
		certificateDriveItemId,
		signedSha256,
	});
	if (!changed) return (await getSignRequest(env.DB, fresh.id)) ?? fresh;
	await recordAudit(env, {
		actorUserId: fresh.owner_id,
		action: "sign.request_completed",
		metadata: { requestId: fresh.id, signedDriveItemId },
	});
	if (owner.email) {
		await mailOwner(
			env,
			fresh,
			owner,
			`"${fresh.title}" is fully signed`,
			`Everyone signed "${fresh.title}". The locked signed PDF and its certificate are in your Drive.\n\n${fresh.origin.replace(/\/+$/, "")}/sign/${fresh.id}`,
		);
	}
	// Signers get a completion note too (no document attached: it may be
	// confidential; the sender can share it from Drive).
	for (const signer of signers) {
		try {
			await sendSystemEmail(env, {
				to: signer.email,
				subject: `"${fresh.title}" is fully signed`,
				text: `Hello ${signer.name},\n\n"${fresh.title}" has been signed by everyone. ${owner.name} (${owner.email}) holds the signed copy and can share it with you.`,
			});
		} catch {
			// Best effort only.
		}
	}
	return { ...fresh, status: "completed", signed_drive_item_id: signedDriveItemId, certificate_drive_item_id: certificateDriveItemId, signed_sha256: signedSha256, completed_at: now };
}
