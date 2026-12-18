import { and, eq, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { getDriveChain } from "@mailflare/plugin-sdk/host/lib/drive/access";
import {
	checkShareLinkPassword,
	consumeShareLinkUse,
	issueShareEditorCookie,
	resolveShareLink,
	shareEditorKind,
	type ResolvedShareLink,
} from "@mailflare/plugin-sdk/host/lib/drive/share-links";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";
import { encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import { driveObjectKey, normalizeDriveName } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { getMimeEssence } from "@mailflare/plugin-sdk/host/lib/http/content-type";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { scanAndRecord } from "@mailflare/plugin-sdk/host/lib/scanning/service";
import { recordDriveVersion } from "@mailflare/plugin-sdk/host/lib/drive/versions";
import { streamDriveFile } from "../../../../system/lib/drive/content";
import { embedNativeFileMetadata, nativeMetadataInstance, workspaceFileUrl } from "@mailflare/plugin-sdk/host/lib/workspace/files";
import type { DriveTokenParams } from "./types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

const publicItem = (row: typeof driveItems.$inferSelect) => ({ id: row.id, kind: row.kind, name: row.name, size: row.size, contentType: row.contentType, updatedAt: row.updatedAt.toISOString() });

/** One upload through an edit link; larger files go through the owner's own Drive upload. */
const MAX_EDIT_UPLOAD_BYTES = 25 * 1024 * 1024;

function notAvailable(status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
	return NextResponse.json({ error, ...extra }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

type ResolvedOk = Extract<ResolvedShareLink, { status: "ok" }>;

/**
 * Resolves the token and passes the password gate. Expired, revoked and
 * unknown links all answer 404 so the response cannot be used to probe which
 * links exist; only a live password-protected link says so (401).
 */
async function resolveAndUnlock(
	env: CloudflareEnv,
	request: Request,
	token: string,
	itemId: string | null,
	submittedPassword?: string | null,
): Promise<{ resolved: ResolvedOk; setCookie?: string } | { error: NextResponse }> {
	const db = getDb(env);
	const resolved = await resolveShareLink(db, token, itemId);
	if (resolved.status !== "ok") return { error: notAvailable(404, "Link not found") };
	const gate = await checkShareLinkPassword(env, request, resolved.link, submittedPassword);
	if (gate.status === "password_required") return { error: notAvailable(401, "Password required", { passwordRequired: true }) };
	if (gate.status === "password_wrong") return { error: notAvailable(401, "Wrong password", { passwordRequired: true, passwordWrong: true }) };
	if (gate.status === "rate_limited") {
		return { error: notAvailable(429, "Too many attempts. Try again later.", { passwordRequired: true }, { "Retry-After": String(gate.retryAfterSeconds) }) };
	}
	return { resolved, setCookie: gate.setCookie };
}

function withCookies(response: Response, cookies: (string | undefined)[]): Response {
	for (const cookie of cookies) if (cookie) response.headers.append("Set-Cookie", cookie);
	return response;
}

/** Public, unauthenticated access to an item (and its subtree) shared by link. */
async function getHandler(request: Request, { params }: DriveTokenParams) {
	const { token } = await params;
	const env = getEnv();
	const db = getDb(env);
	const url = new URL(request.url);
	const target = url.searchParams.get("item");
	const unlock = await resolveAndUnlock(env, request, token, target);
	if ("error" in unlock) return unlock.error;
	const { link, permission, root, item } = unlock.resolved;

	if (url.searchParams.get("download") === "1") {
		if (permission === "view") return notAvailable(403, "This link does not allow downloading");
		// A resumed download (Range past the start) is the same download, not a new one.
		const range = request.headers.get("range");
		const resumed = !!range && !range.trim().startsWith("bytes=0-");
		if (!resumed) {
			const use = await consumeShareLinkUse(db, request, link, "download");
			if (!use.ok) return notAvailable(410, "This link has reached its download limit");
			await recordAudit(env, { targetUserId: root.ownerId, action: "share.link_downloaded", metadata: { linkId: link?.id ?? null, itemId: item.id }, request });
		}
		return withCookies(await streamDriveFile(env, request, item, true), [unlock.setCookie]);
	}
	if (url.searchParams.get("content") === "1") {
		// Inline preview belongs to the view that opened the page; the view
		// cookie from that open keeps it from counting again.
		const use = await consumeShareLinkUse(db, request, link, "view");
		if (!use.ok) return notAvailable(410, "This link has reached its view limit");
		return withCookies(await streamDriveFile(env, request, item, false), [unlock.setCookie, use.setCookie]);
	}

	const use = await consumeShareLinkUse(db, request, link, "view");
	if (!use.ok) return notAvailable(410, "This link has reached its view limit");
	const children = item.kind === "folder" ? await db.select().from(driveItems).where(and(eq(driveItems.parentId, item.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId))) : [];
	const chain = await getDriveChain(db, item);
	const path = chain.slice(chain.findIndex((entry) => entry.id === root.id)).map((entry) => ({ id: entry.id, name: entry.name }));
	// A native file opens in its editor (read-only for view/download links,
	// editable for edit links) instead of forcing a download. The password
	// gate and the view claim above already passed, so issuing the short
	// editor session here cannot bypass either; the editor API re-checks
	// the link on every request.
	const editorKind = await shareEditorKind(env, item);
	const editorCookie = editorKind ? await issueShareEditorCookie(request, unlock.resolved) : null;
	return withCookies(
		NextResponse.json(
			{
				item: publicItem(item),
				items: children.map(publicItem),
				path,
				permission,
				canDownload: permission !== "view",
				canEdit: permission === "edit",
				expiresAt: link?.expiresAt?.toISOString() ?? null,
				editor: editorKind && editorCookie
					? { kind: editorKind, url: workspaceFileUrl(editorKind, item.id), canEdit: permission === "edit" }
					: null,
			},
			{ headers: { "Cache-Control": "no-store" } },
		),
		[unlock.setCookie, use.setCookie, editorCookie ?? undefined],
	);
}

/** Unlocks a password-protected link; the grant cookie then covers preview and download. */
async function postHandler(request: Request, { params }: DriveTokenParams) {
	const { token } = await params;
	const env = getEnv();
	const body = await request.json().catch(() => ({})) as { password?: unknown };
	const password = typeof body.password === "string" ? body.password.slice(0, 256) : null;
	const unlock = await resolveAndUnlock(env, request, token, null, password);
	if ("error" in unlock) return unlock.error;
	return withCookies(NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } }), [unlock.setCookie]);
}

/**
 * Edit links: PUT replaces the shared file, or uploads a new file into the
 * shared folder (`?item=<folder>&name=<file name>`). The owner's storage
 * limit, antivirus scan and encryption policy apply exactly as for their own
 * uploads. View and download links cannot write.
 */
async function putHandler(request: Request, { params }: DriveTokenParams) {
	const { token } = await params;
	const env = getEnv();
	const db = getDb(env);
	const url = new URL(request.url);
	const unlock = await resolveAndUnlock(env, request, token, url.searchParams.get("item"));
	if ("error" in unlock) return unlock.error;
	const { link, permission, root, item } = unlock.resolved;
	if (permission !== "edit") return notAvailable(403, "This link does not allow editing");

	const declared = Number(request.headers.get("content-length") ?? 0);
	if (declared > MAX_EDIT_UPLOAD_BYTES) return notAvailable(413, "File is too large for a share link upload");
	const rawBytes = new Uint8Array(await request.arrayBuffer());
	if (rawBytes.byteLength > MAX_EDIT_UPLOAD_BYTES) return notAvailable(413, "File is too large for a share link upload");

	const isFolder = item.kind === "folder";
	const name = isFolder ? normalizeDriveName(url.searchParams.get("name")) : item.name;
	if (!name) return notAvailable(400, "Enter a file name");

	const contentType = getMimeEssence(request.headers.get("content-type")) ?? (isFolder ? "application/octet-stream" : item.contentType);
	const newItemId = isFolder ? newId("drv") : item.id;
	// An edit-link upload is untrusted: a native file's embedded metadata is
	// rewritten to this instance + this item, never taken from the upload.
	const plainBytes = embedNativeFileMetadata(name, contentType, rawBytes, {
		instance: nativeMetadataInstance(env.APP_URL, request),
		fileId: newItemId,
	});

	const storageLimit = await getDriveStorageLimit(env);
	if (storageLimit !== null) {
		const used = await getDriveStorageUsed(db, root.ownerId);
		if (used - (isFolder ? 0 : item.size) + plainBytes.byteLength > storageLimit) return notAvailable(507, "Insufficient storage");
	}

	const scan = await scanAndRecord(env, {
		source: "drive-upload",
		sourceId: newItemId,
		ownerId: root.ownerId,
		filename: name,
		bytes: plainBytes,
	}).catch(() => null);
	if (scan?.actionTaken === "block") return notAvailable(403, "Blocked by the antivirus scan");

	let bytes: Uint8Array;
	try {
		const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		bytes = shouldEncryptDriveForUser(policy, root.ownerId) ? encryptDriveBytes(plainBytes, env) : plainBytes;
	} catch (error) {
		if (isDriveEncryptionError(error)) return notAvailable(503, error.message);
		throw error;
	}
	const now = new Date();
	if (isFolder) {
		const key = driveObjectKey(root.ownerId, newItemId);
		await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		await db.insert(driveItems).values({
			id: newItemId,
			ownerId: root.ownerId,
			parentId: item.id,
			kind: "file",
			name,
			r2Key: key,
			size: plainBytes.byteLength,
			contentType,
			createdAt: now,
			updatedAt: now,
		});
	} else {
		const key = item.r2Key ?? driveObjectKey(root.ownerId, item.id);
		await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		await db.update(driveItems)
			.set({ size: plainBytes.byteLength, contentType, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
			.where(eq(driveItems.id, item.id));
	}
	// Edit-link writes enter version history like every other write path,
	// including when the shared root is a shared drive.
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: newItemId, bytes, contentType, createdBy: root.ownerId, ownerId: root.ownerId,
		message: isFolder ? "Uploaded via share link" : "Edited via share link",
	}).catch(() => null);
	await recordAudit(env, {
		targetUserId: root.ownerId,
		action: isFolder ? "share.link_uploaded" : "share.link_edited",
		metadata: { linkId: link?.id ?? null, itemId: newItemId, size: plainBytes.byteLength },
		request,
	});
	return withCookies(NextResponse.json({ ok: true, item: { id: newItemId, name, size: plainBytes.byteLength } }), [unlock.setCookie]);
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
export const PUT = appGate("app-drive", putHandler);
