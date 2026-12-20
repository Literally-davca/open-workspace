/*
 * Who may see a signature request. Fail-closed everywhere:
 * - the owner sees everything about their request;
 * - an internal signer (bound workspace account) sees the request they were
 *   asked to sign;
 * - an external signer sees only their own signing screen, and only with a
 *   live token (hash match, not revoked) plus a verified e-mail code grant
 *   for the document itself;
 * - everyone else gets the same "not found" as for a request that never
 *   existed, so ids and tokens cannot be probed.
 */

import { hashSignToken, isSignTokenFormat, verifyGrant } from "./core";
import { expireSignRequestIfDue } from "./service";
import {
	getSignRequest,
	getSignSignerByTokenHash,
	listSignFields,
	listSignSigners,
	type SignFieldRow,
	type SignRequestRow,
	type SignSignerRow,
} from "./store";

export type SignRequestAccess = {
	request: SignRequestRow;
	signers: SignSignerRow[];
	fields: SignFieldRow[];
	role: "owner" | "signer";
	mySigner: SignSignerRow | null;
};

export async function loadSignRequestForUser(
	env: CloudflareEnv,
	userId: string,
	requestId: string,
): Promise<SignRequestAccess | null> {
	const found = await getSignRequest(env.DB, requestId);
	if (!found) return null;
	const request = await expireSignRequestIfDue(env, found);
	const signers = await listSignSigners(env.DB, request.id);
	const mySigner = signers.find((signer) => signer.user_id === userId) ?? null;
	if (request.owner_id !== userId && !mySigner) return null;
	const fields = await listSignFields(env.DB, request.id);
	return { request, signers, fields, role: request.owner_id === userId ? "owner" : "signer", mySigner };
}

export type PublicSignAccess = { request: SignRequestRow; signer: SignSignerRow };

/**
 * Resolves an external signing link. Returns null for a malformed, unknown,
 * revoked or finished token alike. The request must still be pending and
 * the signer still waiting — a completed/cancelled/declined request's links
 * are dead even if a token hash somehow remains.
 */
export async function resolvePublicSigner(env: CloudflareEnv, token: string): Promise<PublicSignAccess | null> {
	if (!isSignTokenFormat(token)) return null;
	const signer = await getSignSignerByTokenHash(env.DB, await hashSignToken(token));
	if (!signer || signer.user_id || signer.token_revoked_at || signer.status !== "pending") return null;
	const found = await getSignRequest(env.DB, signer.request_id);
	if (!found) return null;
	const request = await expireSignRequestIfDue(env, found);
	if (request.status !== "pending") return null;
	return { request, signer };
}

export const SIGN_GRANT_COOKIE = "ep_sign_grant";

export function readGrantCookie(request: Request): string | null {
	const header = request.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const [name, ...rest] = part.trim().split("=");
		if (name === SIGN_GRANT_COOKIE) return decodeURIComponent(rest.join("="));
	}
	return null;
}

/** True when the caller proved control of the signer's mailbox (code grant). */
export async function hasVerifiedGrant(request: Request, signer: SignSignerRow): Promise<boolean> {
	if (!signer.token_hash) return false;
	return verifyGrant(signer.token_hash, signer.id, readGrantCookie(request), Date.now());
}

export function grantCookieHeader(grant: string, request: Request, maxAgeSeconds: number): string {
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return `${SIGN_GRANT_COOKIE}=${encodeURIComponent(grant)}; Path=/api/sign/public; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}
