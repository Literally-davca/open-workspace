import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit/audit-log";
import { getClientIp } from "@/lib/auth/client-ip";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { sendSystemEmail } from "@/lib/email/system-mail";
import { readJsonBody } from "@/lib/http/request";
import { grantCookieHeader, hasVerifiedGrant, resolvePublicSigner } from "@/lib/sign/access";
import {
	SIGN_CODE_MAX_ATTEMPTS,
	SIGN_CODE_REQUEST_MAX,
	SIGN_CODE_REQUEST_WINDOW_MS,
	SIGN_CODE_TTL_MS,
	SIGN_GRANT_TTL_MS,
	accessCodeUsable,
	activeSignerIds,
	generateAccessCode,
	hashAccessCode,
	isAccessCodeFormat,
	rateLimitDecision,
	signGrant,
	timingSafeEqualHex,
	type SignMode,
} from "@/lib/sign/core";
import { NO_STORE, requireSignModule } from "@/lib/sign/http";
import { appendSignEvent, getSignOwner, serializeSignField } from "@/lib/sign/service";
import { listSignFields, listSignSigners, listSignAttemptTimes, recordSignAttempt, updateSignSigner } from "@/lib/sign/store";

const NOT_AVAILABLE = () => NextResponse.json({ error: "This signing link is not available" }, { status: 404 });

async function loadPublic(token: string) {
	const gate = await requireSignModule();
	if (gate.error) return { env: gate.env, access: null, error: gate.error };
	const access = await resolvePublicSigner(gate.env, token);
	if (!access) return { env: gate.env, access: null, error: NOT_AVAILABLE() };
	return { env: gate.env, access, error: null };
}

/**
 * Signing-screen metadata. Before the e-mail code is verified this reveals
 * only who asks and what the document is called; the document and fields
 * unlock with the grant cookie.
 */
export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
	const { token } = await context.params;
	const { env, access, error } = await loadPublic(token);
	if (error || !access) return error;
	const { request: signRequest, signer } = access;
	const owner = await getSignOwner(env, signRequest.owner_id);
	const signers = await listSignSigners(env.DB, signRequest.id);
	const active = activeSignerIds(
		signers.map((entry) => ({ id: entry.id, sortOrder: entry.sort_order, status: entry.status })),
		signRequest.mode as SignMode,
	);
	const verified = await hasVerifiedGrant(request, signer);
	const fields = verified
		? (await listSignFields(env.DB, signRequest.id)).filter((field) => field.signer_id === signer.id)
		: [];
	return NextResponse.json(
		{
			title: signRequest.title,
			message: signRequest.message,
			senderName: owner.name,
			signerName: signer.name,
			signerEmail: signer.email,
			expiresAt: signRequest.expires_at,
			pageCount: signRequest.page_count,
			myTurn: active.includes(signer.id),
			verified,
			fields: fields.map((field) => serializeSignField(field)),
		},
		NO_STORE,
	);
}

/** request-code: e-mail a fresh 6-digit code. verify-code: trade it for a grant. */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const { token } = await context.params;
	const { env, access, error } = await loadPublic(token);
	if (error || !access) return error;
	const { request: signRequest, signer } = access;
	const ip = getClientIp(request);
	const now = Date.now();

	let body: { action?: unknown; code?: unknown };
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	if (body.action === "request-code") {
		const attempts = await listSignAttemptTimes(env.DB, signer.id, "code_request", now - SIGN_CODE_REQUEST_WINDOW_MS);
		const decision = rateLimitDecision(attempts, now, SIGN_CODE_REQUEST_WINDOW_MS, SIGN_CODE_REQUEST_MAX);
		if (!decision.allowed) {
			return NextResponse.json(
				{ error: "Too many codes requested. Wait a few minutes and try again." },
				{ status: 429, headers: { "Retry-After": String(Math.ceil(decision.retryAfterMs / 1000)) } },
			);
		}
		await recordSignAttempt(env.DB, signer.id, "code_request", ip, now);
		const code = generateAccessCode();
		await updateSignSigner(env.DB, signer.id, {
			code_hash: await hashAccessCode(signer.id, code),
			code_expires_at: now + SIGN_CODE_TTL_MS,
			code_attempts: 0,
		});
		let sent = false;
		try {
			sent = await sendSystemEmail(env, {
				to: signer.email,
				subject: `Your OpenSign verification code: ${code}`,
				text: `Hello ${signer.name},\n\nYour verification code for signing "${signRequest.title}" is ${code}. It is valid for 15 minutes.\n\nIf you did not request this code, you can ignore this e-mail.`,
			});
		} catch (mailError) {
			console.error("OpenSign code mail failed", { signerId: signer.id, error: mailError });
		}
		if (!sent) {
			return NextResponse.json({ error: "The code could not be e-mailed. Please contact the sender." }, { status: 503 });
		}
		await appendSignEvent(env.DB, signRequest.id, "code_requested", signer.email, ip ?? "", now);
		return NextResponse.json({ ok: true, email: signer.email }, NO_STORE);
	}

	if (body.action === "verify-code") {
		const code = typeof body.code === "string" ? body.code.trim() : "";
		await recordSignAttempt(env.DB, signer.id, "code_verify", ip, now);
		const usable = accessCodeUsable(
			{ codeHash: signer.code_hash, codeExpiresAt: signer.code_expires_at, codeAttempts: signer.code_attempts },
			now,
		);
		const matches =
			usable && isAccessCodeFormat(code) && timingSafeEqualHex(await hashAccessCode(signer.id, code), signer.code_hash ?? "");
		if (!matches) {
			const attempts = signer.code_attempts + 1;
			await updateSignSigner(env.DB, signer.id, {
				code_attempts: attempts,
				...(attempts >= SIGN_CODE_MAX_ATTEMPTS ? { code_hash: null, code_expires_at: null } : {}),
			});
			await recordAudit(env, {
				action: "sign.code_failed",
				metadata: { requestId: signRequest.id, signerEmail: signer.email },
				request,
			});
			return NextResponse.json({ error: "That code is not valid. Check it or request a new one." }, { status: 400 });
		}
		await updateSignSigner(env.DB, signer.id, {
			code_hash: null,
			code_expires_at: null,
			code_attempts: 0,
			viewed_at: signer.viewed_at ?? now,
		});
		await appendSignEvent(env.DB, signRequest.id, "code_verified", signer.email, ip ?? "", now);
		const grant = await signGrant(signer.token_hash!, signer.id, now + SIGN_GRANT_TTL_MS);
		return NextResponse.json(
			{ ok: true },
			{ ...NO_STORE, headers: { "Cache-Control": "no-store", "Set-Cookie": grantCookieHeader(grant, request, SIGN_GRANT_TTL_MS / 1000) } },
		);
	}

	return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
