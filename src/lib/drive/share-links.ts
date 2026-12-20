import { and, count, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems, driveShareLinkAttempts, driveShareLinks, users } from "@/db/schema";
import { recordAudit } from "@/lib/audit/audit-log";
import { getClientIp } from "@/lib/auth/client-ip";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { newId } from "@/lib/ids";
import { getDriveChain, getDriveItem } from "./access";
import type { DriveRow } from "./types";
import { nativeMetadataKind, type WorkspaceFileKind } from "@/lib/workspace/files";
import { isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
import { decryptDriveBytes } from "./encryption";
import { driveObjectKey } from "./utils";
import { enforceGuardFile, enforceGuardUnscannable } from "@/lib/guard/enforce";
import { GUARD_MAX_FILE_BYTES } from "@/lib/guard/core";

/**
 * Public share links for Drive items, replacing the single plaintext
 * `drive_items.link_token` (which still resolves, as a legacy download link,
 * until the owner turns it off).
 *
 * A link token is 32 random bytes; only its SHA-256 hash is stored, so the
 * working URL exists only in the response that created it. Links can carry an
 * expiry, a bcrypt password, view/download limits and a permission:
 * `view` (open and preview inline), `download` (view + download) or `edit`
 * (download + replace the file / upload into the folder). Every check fails
 * closed: an expired, revoked, exhausted or password-locked link answers the
 * same "not available" as a link that never existed, except that a valid
 * password prompt is offered when the link itself is live.
 */

type Db = ReturnType<typeof getDb>;
export type ShareLinkRow = typeof driveShareLinks.$inferSelect;
export type ShareLinkPermission = "view" | "suggest" | "download" | "edit";

export type ShareLinkDto = {
	id: string;
	itemId: string;
	itemName: string | null;
	itemKind: string | null;
	label: string;
	permission: ShareLinkPermission;
	hasPassword: boolean;
	expiresAt: string | null;
	maxViews: number | null;
	maxDownloads: number | null;
	viewCount: number;
	downloadCount: number;
	revokedAt: string | null;
	lastAccessedAt: string | null;
	createdAt: string;
	status: "active" | "expired" | "revoked" | "exhausted";
};

export type ShareLinkInput = {
	label: string;
	permission: ShareLinkPermission;
	password: string | null;
	expiresAt: Date | null;
	maxViews: number | null;
	maxDownloads: number | null;
};

export const SHARE_LINK_PASSWORD_MIN = 4;
export const SHARE_LINK_PASSWORD_MAX = 128;
export const SHARE_LINK_MAX_LIMIT = 100_000;
export const SHARE_LINK_PASSWORD_MAX_ATTEMPTS = 10;
export const SHARE_LINK_PASSWORD_WINDOW_MS = 15 * 60 * 1000;
const MAX_EXPIRY_MS = 5 * 365 * 24 * 60 * 60 * 1000;

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 256 bits from the platform CSPRNG, URL-safe. */
export function generateShareToken(): string {
	return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function isShareTokenFormat(token: string): boolean {
	return /^[A-Za-z0-9_-]{32,64}$/.test(token);
}

export async function hashShareToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ow-share-link:${token}`));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Constant-time-ish comparison for equal-length hex digests. */
export function timingSafeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
	return diff === 0;
}

function parseLimit(value: unknown): number | null | undefined {
	if (value === null || value === undefined || value === "") return null;
	const parsed = typeof value === "number" ? value : Number(value);
	if (!Number.isInteger(parsed) || parsed < 1 || parsed > SHARE_LINK_MAX_LIMIT) return undefined;
	return parsed;
}

/**
 * Validates a create/update payload. `partial` (update) keeps omitted fields
 * out of the result; a password of "" or null clears it, `expiresAt: null`
 * removes the expiry. Expiry may be an ISO date or `expiresInDays`.
 */
export function parseShareLinkInput(
	body: Record<string, unknown>,
	options: { partial?: boolean; now?: Date } = {},
): { ok: true; value: Partial<ShareLinkInput> & { passwordSet: boolean } } | { ok: false; error: string } {
	const now = options.now ?? new Date();
	const value: Partial<ShareLinkInput> = {};
	let passwordSet = false;
	const present = (key: string) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;

	if (!options.partial || present("label")) {
		const label = typeof body.label === "string" ? body.label.trim() : "";
		if (label.length > 80) return { ok: false, error: "Label is too long" };
		value.label = label;
	}
	if (!options.partial || present("permission")) {
		const permission = body.permission ?? "download";
		if (permission !== "view" && permission !== "suggest" && permission !== "download" && permission !== "edit") return { ok: false, error: "Unknown permission" };
		value.permission = permission;
	}
	if (present("password")) {
		passwordSet = true;
		const password = body.password;
		if (password === null || password === "") value.password = null;
		else if (typeof password !== "string" || password.length < SHARE_LINK_PASSWORD_MIN || password.length > SHARE_LINK_PASSWORD_MAX) {
			return { ok: false, error: `Password must be ${SHARE_LINK_PASSWORD_MIN} to ${SHARE_LINK_PASSWORD_MAX} characters` };
		} else value.password = password;
	} else if (!options.partial) value.password = null;

	if (present("expiresAt") || present("expiresInDays")) {
		let expiresAt: Date | null = null;
		if (present("expiresInDays") && body.expiresInDays !== null && body.expiresInDays !== "") {
			// A malformed relative expiry must fail, never silently clear the
			// expiry and leave the link live forever.
			if (typeof body.expiresInDays !== "number" || !Number.isFinite(body.expiresInDays) || body.expiresInDays <= 0) {
				return { ok: false, error: "Expiry must be a positive number of days" };
			}
			if (body.expiresInDays > 1825) return { ok: false, error: "Expiry is too far in the future" };
			expiresAt = new Date(now.getTime() + body.expiresInDays * 24 * 60 * 60 * 1000);
		} else if (body.expiresAt !== null && body.expiresAt !== "" && body.expiresAt !== undefined) {
			expiresAt = new Date(String(body.expiresAt));
			if (Number.isNaN(expiresAt.getTime())) return { ok: false, error: "Expiry is not a valid date" };
		}
		if (expiresAt && (expiresAt.getTime() <= now.getTime() || expiresAt.getTime() - now.getTime() > MAX_EXPIRY_MS)) {
			return { ok: false, error: "Expiry must be in the future, at most five years ahead" };
		}
		value.expiresAt = expiresAt;
	} else if (!options.partial) value.expiresAt = null;

	for (const key of ["maxViews", "maxDownloads"] as const) {
		if (present(key)) {
			const parsed = parseLimit(body[key]);
			if (parsed === undefined) return { ok: false, error: `Limit must be between 1 and ${SHARE_LINK_MAX_LIMIT}` };
			value[key] = parsed;
		} else if (!options.partial) value[key] = null;
	}
	return { ok: true, value: { ...value, passwordSet } };
}

export function shareLinkStatus(link: ShareLinkRow, now = new Date()): ShareLinkDto["status"] {
	if (link.revokedAt) return "revoked";
	if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) return "expired";
	if ((link.maxViews !== null && link.viewCount >= link.maxViews) || (link.maxDownloads !== null && link.downloadCount >= link.maxDownloads)) return "exhausted";
	return "active";
}

export function toShareLinkDto(link: ShareLinkRow, item?: { name: string; kind: string } | null): ShareLinkDto {
	return {
		id: link.id,
		itemId: link.itemId,
		itemName: item?.name ?? null,
		itemKind: item?.kind ?? null,
		label: link.label,
		permission: link.permission,
		hasPassword: !!link.passwordHash,
		expiresAt: link.expiresAt?.toISOString() ?? null,
		maxViews: link.maxViews,
		maxDownloads: link.maxDownloads,
		viewCount: link.viewCount,
		downloadCount: link.downloadCount,
		revokedAt: link.revokedAt?.toISOString() ?? null,
		lastAccessedAt: link.lastAccessedAt?.toISOString() ?? null,
		createdAt: link.createdAt.toISOString(),
		status: shareLinkStatus(link),
	};
}

function auditMetadata(link: ShareLinkRow): Record<string, unknown> {
	return {
		linkId: link.id,
		itemId: link.itemId,
		permission: link.permission,
		hasPassword: !!link.passwordHash,
		expiresAt: link.expiresAt?.toISOString() ?? null,
		maxViews: link.maxViews,
		maxDownloads: link.maxDownloads,
	};
}

/** Creates a link and returns the one-time token; only its hash is stored. */
export async function createShareLink(
	env: CloudflareEnv,
	ownerId: string,
	item: DriveRow,
	input: ShareLinkInput,
	request?: Request,
): Promise<{ link: ShareLinkDto; token: string }> {
	// OpenGuard (DLP): scan the file before a public link exists. No-op
	// while the guard module is off; block/quarantine throws and no link is
	// created. Folders and oversized files cannot be scanned here, so they
	// go through the unscannable decision (fail-closed only under an
	// explicit block/quarantine drive rule). Warn has no channel in this
	// return shape, so it is recorded and the link is created.
	const guardActor = { id: ownerId, email: "" };
	if (item.kind === "file" && Number(item.size) <= GUARD_MAX_FILE_BYTES) {
		const object = await env.BUCKET.get(item.r2Key ?? driveObjectKey(item.ownerId, item.id)).catch(() => null);
		if (object) {
			await enforceGuardFile(env, {
				actor: guardActor,
				scope: "drive",
				bytes: decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env),
				contentType: item.contentType ?? "application/octet-stream",
				name: item.name,
				sourceRef: `drive-share:${item.id}`,
			});
		} else {
			await enforceGuardUnscannable(env, {
				actor: guardActor,
				scope: "drive",
				sourceRef: `drive-share:${item.id}`,
				extractionStatus: "skipped-unsupported",
			});
		}
	} else {
		await enforceGuardUnscannable(env, {
			actor: guardActor,
			scope: "drive",
			sourceRef: `drive-share:${item.id}`,
			extractionStatus: "skipped-unsupported",
		});
	}
	const token = generateShareToken();
	const now = new Date();
	const row: ShareLinkRow = {
		id: newId("shl"),
		itemId: item.id,
		ownerId,
		tokenHash: await hashShareToken(token),
		label: input.label,
		permission: input.permission,
		passwordHash: input.password ? hashPassword(input.password) : null,
		expiresAt: input.expiresAt,
		maxViews: input.maxViews,
		maxDownloads: input.maxDownloads,
		viewCount: 0,
		downloadCount: 0,
		revokedAt: null,
		lastAccessedAt: null,
		createdAt: now,
		updatedAt: now,
	};
	await getDb(env).insert(driveShareLinks).values(row);
	await recordAudit(env, { actorUserId: ownerId, action: "share.link_created", metadata: auditMetadata(row), request });
	return { link: toShareLinkDto(row, item), token };
}

export async function listShareLinksForItem(db: Db, itemId: string): Promise<ShareLinkDto[]> {
	const rows = await db.select().from(driveShareLinks).where(eq(driveShareLinks.itemId, itemId)).orderBy(desc(driveShareLinks.createdAt));
	return rows.map((row) => toShareLinkDto(row));
}

/** Every link the owner created, newest first, with the item it points at. */
export async function listShareLinksForOwner(db: Db, ownerId: string): Promise<ShareLinkDto[]> {
	const rows = await db
		.select({ link: driveShareLinks, itemName: driveItems.name, itemKind: driveItems.kind })
		.from(driveShareLinks)
		.leftJoin(driveItems, eq(driveItems.id, driveShareLinks.itemId))
		.where(eq(driveShareLinks.ownerId, ownerId))
		.orderBy(desc(driveShareLinks.createdAt))
		.limit(500);
	return rows.map((row) => toShareLinkDto(row.link, row.itemName ? { name: row.itemName, kind: row.itemKind ?? "file" } : null));
}

async function loadOwnedLink(db: Db, ownerId: string, linkId: string): Promise<ShareLinkRow | null> {
	const [link] = await db.select().from(driveShareLinks).where(and(eq(driveShareLinks.id, linkId), eq(driveShareLinks.ownerId, ownerId))).limit(1);
	return link ?? null;
}

export async function updateShareLink(
	env: CloudflareEnv,
	ownerId: string,
	linkId: string,
	patch: Partial<ShareLinkInput> & { passwordSet: boolean; revoked?: boolean },
	request?: Request,
): Promise<ShareLinkDto | null> {
	const db = getDb(env);
	const link = await loadOwnedLink(db, ownerId, linkId);
	if (!link) return null;
	const values: Partial<ShareLinkRow> = { updatedAt: new Date() };
	if (patch.label !== undefined) values.label = patch.label;
	if (patch.permission !== undefined) values.permission = patch.permission;
	if (patch.expiresAt !== undefined) values.expiresAt = patch.expiresAt;
	if (patch.maxViews !== undefined) values.maxViews = patch.maxViews;
	if (patch.maxDownloads !== undefined) values.maxDownloads = patch.maxDownloads;
	if (patch.passwordSet) values.passwordHash = patch.password ? hashPassword(patch.password) : null;
	if (patch.revoked !== undefined) values.revokedAt = patch.revoked ? new Date() : null;
	await db.update(driveShareLinks).set(values).where(eq(driveShareLinks.id, linkId));
	const updated = { ...link, ...values };
	await recordAudit(env, {
		actorUserId: ownerId,
		action: patch.revoked ? "share.link_revoked" : "share.link_updated",
		metadata: auditMetadata(updated),
		request,
	});
	return toShareLinkDto(updated);
}

export async function deleteShareLink(env: CloudflareEnv, ownerId: string, linkId: string, request?: Request): Promise<boolean> {
	const db = getDb(env);
	const link = await loadOwnedLink(db, ownerId, linkId);
	if (!link) return false;
	await db.delete(driveShareLinks).where(eq(driveShareLinks.id, linkId));
	await recordAudit(env, { actorUserId: ownerId, action: "share.link_deleted", metadata: auditMetadata(link), request });
	return true;
}

export type ResolvedShareLink =
	| { status: "ok"; link: ShareLinkRow | null; legacy: boolean; permission: ShareLinkPermission; root: DriveRow; item: DriveRow }
	| { status: "not_found" | "expired" | "revoked" | "exhausted" };

/**
 * Resolves a token to its root item (optionally narrowed to a descendant).
 * Legacy plaintext `link_token`s still resolve as download links. The caller
 * still has to pass the password gate and consume view/download budget.
 */
export async function resolveShareLink(db: Db, token: string, itemId?: string | null): Promise<ResolvedShareLink> {
	if (!isShareTokenFormat(token)) return { status: "not_found" };
	const tokenHash = await hashShareToken(token);
	const [link] = await db.select().from(driveShareLinks).where(eq(driveShareLinks.tokenHash, tokenHash)).limit(1);
	let root: DriveRow | null = null;
	let permission: ShareLinkPermission = "download";
	if (link) {
		if (link.revokedAt) return { status: "revoked" };
		if (link.expiresAt && link.expiresAt.getTime() <= Date.now()) return { status: "expired" };
		root = await getDriveItem(db, link.itemId);
		permission = link.permission;
	} else {
		const [legacyRoot] = await db.select().from(driveItems).where(eq(driveItems.linkToken, token)).limit(1);
		root = legacyRoot ?? null;
	}
	if (!root || root.trashedAt) return { status: "not_found" };
	// A hidden Drive turns its shared links off too, so a blocked owner cannot use them either.
	const [owner] = await db.select({ driveEnabled: users.driveEnabled, disabled: users.disabled, deletedAt: users.deletedAt }).from(users).where(eq(users.id, root.ownerId)).limit(1);
	if (!owner || !owner.driveEnabled || owner.disabled || owner.deletedAt) return { status: "not_found" };
	let item = root;
	if (itemId && itemId !== root.id) {
		const found = await getDriveItem(db, itemId);
		if (!found) return { status: "not_found" };
		item = found;
	}
	const chain = await getDriveChain(db, item);
	if (chain.some((entry) => entry.trashedAt) || !chain.some((entry) => entry.id === root!.id)) return { status: "not_found" };
	return { status: "ok", link: link ?? null, legacy: !link, permission, root, item };
}

// ---- Password gate -------------------------------------------------------

const GRANT_COOKIE_PREFIX = "ow_sg_";
const VIEW_COOKIE_PREFIX = "ow_sv_";
export const SHARE_GRANT_MAX_AGE_SECONDS = 12 * 60 * 60;
export const SHARE_VIEW_MAX_AGE_SECONDS = 30 * 60;

function cookieValue(request: Request, name: string): string | null {
	const header = request.headers.get("cookie") ?? "";
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return rest.join("=") || null;
	}
	return null;
}

async function grantSignature(link: ShareLinkRow, purpose: "grant" | "view", expiresAtMs: number): Promise<string> {
	// Bound to the password hash and token hash: changing either invalidates
	// outstanding grants, and nothing secret is needed beyond the row itself.
	return sha256Hex(`ow-share-${purpose}:${link.id}:${link.tokenHash}:${link.passwordHash ?? ""}:${expiresAtMs}`);
}

export async function shareGrantCookie(request: Request, link: ShareLinkRow, purpose: "grant" | "view"): Promise<string> {
	const maxAge = purpose === "grant" ? SHARE_GRANT_MAX_AGE_SECONDS : SHARE_VIEW_MAX_AGE_SECONDS;
	const expiresAtMs = Date.now() + maxAge * 1000;
	const value = `${expiresAtMs}.${await grantSignature(link, purpose, expiresAtMs)}`;
	const name = `${purpose === "grant" ? GRANT_COOKIE_PREFIX : VIEW_COOKIE_PREFIX}${link.tokenHash.slice(0, 16)}`;
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	return `${name}=${value}; Path=/api/drive/public; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

async function hasValidGrant(request: Request, link: ShareLinkRow, purpose: "grant" | "view"): Promise<boolean> {
	const name = `${purpose === "grant" ? GRANT_COOKIE_PREFIX : VIEW_COOKIE_PREFIX}${link.tokenHash.slice(0, 16)}`;
	const raw = cookieValue(request, name);
	if (!raw) return false;
	const [expires, signature] = raw.split(".");
	const expiresAtMs = Number(expires);
	if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() || !signature) return false;
	return timingSafeEqualHex(signature, await grantSignature(link, purpose, expiresAtMs));
}

export type PasswordGateResult =
	| { status: "ok"; setCookie?: string }
	| { status: "password_required" }
	| { status: "password_wrong" }
	| { status: "rate_limited"; retryAfterSeconds: number };

/**
 * Checks the password for a link: a grant cookie from an earlier unlock, an
 * `x-share-password` header, or a password submitted to the unlock endpoint.
 * Wrong guesses are counted per link and client address; after
 * SHARE_LINK_PASSWORD_MAX_ATTEMPTS in the window the gate locks for everyone
 * from that address, correct password or not.
 */
export async function checkShareLinkPassword(
	env: CloudflareEnv,
	request: Request,
	link: ShareLinkRow | null,
	submittedPassword?: string | null,
): Promise<PasswordGateResult> {
	if (!link?.passwordHash) return { status: "ok" };
	if (await hasValidGrant(request, link, "grant")) return { status: "ok" };
	const password = submittedPassword ?? request.headers.get("x-share-password");
	if (!password) return { status: "password_required" };
	const db = getDb(env);
	const ip = getClientIp(request) ?? "unknown";
	const ipHash = await sha256Hex(`ow-share-attempt:${link.id}:${ip}`);
	const since = new Date(Date.now() - SHARE_LINK_PASSWORD_WINDOW_MS);
	const [attempts] = await db
		.select({ total: count() })
		.from(driveShareLinkAttempts)
		.where(and(eq(driveShareLinkAttempts.linkId, link.id), eq(driveShareLinkAttempts.ipHash, ipHash), gt(driveShareLinkAttempts.attemptedAt, since)));
	if ((attempts?.total ?? 0) >= SHARE_LINK_PASSWORD_MAX_ATTEMPTS) {
		return { status: "rate_limited", retryAfterSeconds: Math.ceil(SHARE_LINK_PASSWORD_WINDOW_MS / 1000) };
	}
	if (!verifyPassword(password, link.passwordHash)) {
		await db.insert(driveShareLinkAttempts).values({ id: newId("sha"), linkId: link.id, ipHash, attemptedAt: new Date() });
		await recordAudit(env, {
			targetUserId: link.ownerId,
			action: "share.link_password_failed",
			metadata: { linkId: link.id, itemId: link.itemId },
			request,
		});
		return { status: "password_wrong" };
	}
	await db.delete(driveShareLinkAttempts).where(and(eq(driveShareLinkAttempts.linkId, link.id), eq(driveShareLinkAttempts.ipHash, ipHash)));
	return { status: "ok", setCookie: await shareGrantCookie(request, link, "grant") };
}

// ---- View / download budget ----------------------------------------------

/**
 * Atomically claims one view or download. The conditional update is the
 * claim: when the limit is already reached (or the link was just revoked or
 * expired) it matches no row and the caller must refuse. Legacy links have
 * no budget. A view cookie makes repeat opens inside half an hour one view.
 */
export async function consumeShareLinkUse(
	db: Db,
	request: Request,
	link: ShareLinkRow | null,
	kind: "view" | "download",
): Promise<{ ok: boolean; setCookie?: string }> {
	if (!link) return { ok: true };
	if (kind === "view" && (await hasValidGrant(request, link, "view"))) return { ok: true };
	const now = new Date();
	const budget = kind === "view"
		? or(isNull(driveShareLinks.maxViews), lt(driveShareLinks.viewCount, driveShareLinks.maxViews))
		: or(isNull(driveShareLinks.maxDownloads), lt(driveShareLinks.downloadCount, driveShareLinks.maxDownloads));
	const claimed = await db
		.update(driveShareLinks)
		.set({
			...(kind === "view"
				? { viewCount: sql`${driveShareLinks.viewCount} + 1` }
				: { downloadCount: sql`${driveShareLinks.downloadCount} + 1` }),
			lastAccessedAt: now,
			updatedAt: now,
		})
		.where(and(
			eq(driveShareLinks.id, link.id),
			isNull(driveShareLinks.revokedAt),
			or(isNull(driveShareLinks.expiresAt), gt(driveShareLinks.expiresAt, now)),
			budget,
		))
		.returning({ id: driveShareLinks.id });
	if (!claimed.length) return { ok: false };
	return kind === "view" ? { ok: true, setCookie: await shareGrantCookie(request, link, "view") } : { ok: true };
}

// ---- Editor session ------------------------------------------------------

/**
 * Opening a native file (.opendocs/.opensheets/.openslides, legacy
 * .epdoc/.epsheet/.epslides included) through a share link goes to the
 * Workspace editor, not to a download. The editor API normally requires a
 * signed-in user, so the public page — after the password gate and the view
 * budget have passed — issues a short-lived editor session cookie instead:
 *
 * - HttpOnly, SameSite=Lax, and scoped by `Path` to the one file's editor
 *   API (`/api/workspace/files/<itemId>`), so it is never sent anywhere else
 *   and the share token itself never reaches the editor URL or its logs.
 * - The value carries only an expiry, the link id (or the legacy root id)
 *   and a signature bound to the link's token hash, password hash and the
 *   item id. Changing the password invalidates outstanding sessions.
 * - Nothing in the cookie is trusted for authorization: every editor
 *   request re-reads the link, so revoking it, letting it expire or
 *   downgrading edit to view takes effect immediately, and the item must
 *   still sit inside the shared subtree, untrashed, under an owner whose
 *   Drive is still on. The view budget is claimed once, when the public
 *   page issues the session; editor loads inside it are that same view.
 */
export const SHARE_EDITOR_MAX_AGE_SECONDS = 4 * 60 * 60;

const EDITOR_COOKIE_PREFIX = "ow_se_";
const EDITOR_MODULE: Record<WorkspaceFileKind, WorkspaceModuleId> = { doc: "docs", sheet: "sheets", slide: "slides" };

/**
 * The editor kind a shared item opens in, or null when it stays a preview:
 * only native formats, and only while that editor module is enabled (a
 * disabled module's editor page is a dead end, so the public page keeps its
 * preview/download instead of redirecting into it).
 */
export async function shareEditorKind(env: CloudflareEnv, item: Pick<DriveRow, "kind" | "name" | "contentType">): Promise<WorkspaceFileKind | null> {
	if (item.kind !== "file") return null;
	const kind = nativeMetadataKind(item.name, item.contentType);
	if (!kind) return null;
	return (await isWorkspaceModuleEnabled(env.DB, EDITOR_MODULE[kind])) ? kind : null;
}

async function editorCookieName(itemId: string): Promise<string> {
	return `${EDITOR_COOKIE_PREFIX}${(await sha256Hex(`ow-share-editor-item:${itemId}`)).slice(0, 16)}`;
}

function editorSignature(parts: (string | number)[]): Promise<string> {
	return sha256Hex(`ow-share-editor:${parts.join(":")}`);
}

/** Issues the editor session cookie for a resolved, unlocked share link. */
export async function issueShareEditorCookie(
	request: Request,
	resolved: Extract<ResolvedShareLink, { status: "ok" }>,
): Promise<string | null> {
	const { link, root, item } = resolved;
	if (item.kind !== "file") return null;
	let maxAge = SHARE_EDITOR_MAX_AGE_SECONDS;
	if (link?.expiresAt) {
		maxAge = Math.min(maxAge, Math.floor((link.expiresAt.getTime() - Date.now()) / 1000));
		if (maxAge <= 0) return null;
	}
	const expiresAtMs = Date.now() + maxAge * 1000;
	const value = link
		? `${expiresAtMs}.${link.id}.${await editorSignature([link.id, link.tokenHash, link.passwordHash ?? "", item.id, expiresAtMs])}`
		: `${expiresAtMs}.legacy.${root.id}.${await editorSignature(["legacy", root.id, root.linkToken ?? "", item.id, expiresAtMs])}`;
	const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
	// Path=/api, not just the file route: the same session is resolved
	// by the suggestions API (/api/drive/items/<id>/suggestions) and by
	// media/font serving for shared documents. Scoped to the file
	// route, the cookie never reached those endpoints and anonymous
	// view+suggest links (and shared-doc images/fonts) silently
	// failed. The cookie name is per-item and the signature binds the
	// item id, so the wider path does not widen what it unlocks.
	return `${await editorCookieName(item.id)}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export type ShareEditorSession = {
	permission: ShareLinkPermission;
	link: ShareLinkRow | null;
	legacy: boolean;
	root: DriveRow;
	item: DriveRow;
};

/**
 * Resolves an editor session cookie for exactly this item, re-checking the
 * link in the database. Any mismatch — forged, expired, revoked, password
 * changed, item moved out of the shared subtree or trashed — answers null,
 * which the editor API treats like no session at all.
 */
export async function resolveShareEditorSession(db: Db, request: Request, itemId: string): Promise<ShareEditorSession | null> {
	const raw = cookieValue(request, await editorCookieName(itemId));
	if (!raw) return null;
	const parts = raw.split(".");
	const expiresAtMs = Number(parts[0]);
	if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null;

	let link: ShareLinkRow | null = null;
	let root: DriveRow | null = null;
	let permission: ShareLinkPermission = "download";
	if (parts[1] === "legacy" && parts.length === 4) {
		root = await getDriveItem(db, parts[2]!);
		if (!root?.linkToken) return null;
		const expected = await editorSignature(["legacy", root.id, root.linkToken, itemId, expiresAtMs]);
		if (!timingSafeEqualHex(parts[3]!, expected)) return null;
	} else if (parts.length === 3) {
		const [row] = await db.select().from(driveShareLinks).where(eq(driveShareLinks.id, parts[1]!)).limit(1);
		if (!row) return null;
		const expected = await editorSignature([row.id, row.tokenHash, row.passwordHash ?? "", itemId, expiresAtMs]);
		if (!timingSafeEqualHex(parts[2]!, expected)) return null;
		if (row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return null;
		link = row;
		permission = row.permission;
		root = await getDriveItem(db, row.itemId);
	} else {
		return null;
	}
	if (!root || root.trashedAt) return null;
	const [owner] = await db.select({ driveEnabled: users.driveEnabled, disabled: users.disabled, deletedAt: users.deletedAt }).from(users).where(eq(users.id, root.ownerId)).limit(1);
	if (owner && (!owner.driveEnabled || owner.disabled || owner.deletedAt)) return null;
	const item = itemId === root.id ? root : await getDriveItem(db, itemId);
	if (!item || item.kind !== "file") return null;
	const chain = await getDriveChain(db, item);
	if (chain.some((entry) => entry.trashedAt) || !chain.some((entry) => entry.id === root!.id)) return null;
	return { permission, link, legacy: !link, root, item };
}

/** Prunes password attempts older than a day; called from the daily job. */
export async function pruneShareLinkAttempts(env: CloudflareEnv, now = new Date()): Promise<void> {
	try {
		await getDb(env).delete(driveShareLinkAttempts).where(lt(driveShareLinkAttempts.attemptedAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)));
	} catch {
		// Table may not exist before the migration runs; the limiter counts a window anyway.
	}
}
