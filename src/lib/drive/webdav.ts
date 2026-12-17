import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { getClientIp } from "@/lib/auth/client-ip";
import { hasPasswordHash, verifyPassword } from "@/lib/auth/password";
import { getUserFromSession } from "@/lib/auth/session";
import { isFeatureEnabled } from "@/lib/features/ep-features";
import { getInlineContentType, getMimeEssence } from "@/lib/http/content-type";
import { driveObjectKey, driveContentDisposition, normalizeDriveName, DRIVE_MAX_DEPTH, DRIVE_PART_BYTES } from "@/lib/drive/utils";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";
import { recordDriveVersion } from "@/lib/drive/versions";
import { listSharedDrivesForUser, sharedDriveRoleFor, type SharedDrive, type SharedDriveRole } from "@/lib/drive/shared-drives";
import { newId } from "@/lib/ids";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { embedNativeFileMetadata } from "@/lib/workspace/files";

const WEBDAV_PREFIX = "/webdav";
const ALLOW_METHODS = "OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL, DELETE";

/**
 * A PUT body is buffered whole (scan + optional encryption), so cap it at one
 * Drive upload part instead of letting a client exhaust the isolate's memory.
 * Larger files go through the chunked Drive upload.
 */
export const WEBDAV_MAX_PUT_BYTES = DRIVE_PART_BYTES;

/** Compared against when the account does not exist or has no password, so the response time does not reveal which. */
const DUMMY_PASSWORD_HASH = "$2b$12$u8nZOHwqAvgsgD4L3vIyqOgjOQAiuMSXb50iYYqJ/6bzYaCicIX5C";

export function isDriveWebDavPath(pathname: string): boolean {
	return pathname === WEBDAV_PREFIX || pathname.startsWith(`${WEBDAV_PREFIX}/`);
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function unauthorized(): Response {
	return new Response("Authentication required", {
		status: 401,
		headers: {
			"WWW-Authenticate": 'Basic realm="Open Workspace Drive"',
		},
	});
}

/**
 * Headers for serving a stored file over WebDAV. The stored content type is
 * uploader-controlled, so only the inline whitelist may render on this origin;
 * everything else (HTML, SVG, …) downloads as octet-stream. nosniff plus a
 * sandbox CSP keep even a whitelisted type from being reinterpreted as script.
 */
export function webDavFileHeaders(name: string, contentType: string | null | undefined, size: number, updatedAt: Date): Record<string, string> {
	const inlineType = getInlineContentType(contentType);
	return {
		"Content-Type": inlineType ?? "application/octet-stream",
		"Content-Length": String(size),
		"Content-Disposition": driveContentDisposition(name, inlineType !== null),
		"Content-Security-Policy": "default-src 'none'; sandbox",
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store",
		"Last-Modified": updatedAt.toUTCString(),
	};
}

/**
 * Path segments below /webdav, normalized the same way Drive names are stored,
 * or null for a malformed escape, a name that normalizes away (".", "..",
 * separators only) or an over-deep path. Normalizing here means a segment
 * like "a%2Fb" can never address anything but the single name "a b".
 */
export function parseWebDavSegments(pathname: string): string[] | null {
	const rest = pathname.slice(WEBDAV_PREFIX.length);
	const raw = rest.split("/").filter(Boolean);
	if (raw.length > DRIVE_MAX_DEPTH + 1) return null;
	const segments: string[] = [];
	for (const part of raw) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(part);
		} catch {
			return null;
		}
		const name = normalizeDriveName(decoded);
		if (!name) return null;
		segments.push(name);
	}
	return segments;
}

/**
 * Credentials this isolate verified recently. A syncing WebDAV client sends
 * Basic auth on every request; only unverified credentials are guesses and
 * spend the per-IP budget, exactly like app passwords (allowAppPasswordGuess).
 */
const AUTH_CACHE_TTL_MS = 120_000;
const AUTH_CACHE_MAX = 200;
const verifiedCredentials = new Map<string, number>();

async function credentialDigest(email: string, password: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${email}\0${password}`));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function rememberVerified(digest: string): void {
	if (verifiedCredentials.size >= AUTH_CACHE_MAX && !verifiedCredentials.has(digest)) {
		const oldest = verifiedCredentials.keys().next().value;
		if (oldest !== undefined) verifiedCredentials.delete(oldest);
	}
	verifiedCredentials.delete(digest);
	verifiedCredentials.set(digest, Date.now() + AUTH_CACHE_TTL_MS);
}

function wasVerifiedRecently(digest: string): boolean {
	const expiresAt = verifiedCredentials.get(digest);
	if (expiresAt === undefined) return false;
	if (expiresAt <= Date.now()) {
		verifiedCredentials.delete(digest);
		return false;
	}
	return true;
}

/** Spend one guess from the login limiter under a WebDAV-only key, so guessing here cannot lock out web sign-in. */
async function allowWebDavAuthGuess(env: CloudflareEnv, request: Request): Promise<boolean> {
	if (!env.LOGIN_RATE_LIMIT) return true;
	try {
		return (await env.LOGIN_RATE_LIMIT.limit({ key: `webdav:${getClientIp(request) ?? "unknown"}` })).success;
	} catch (error) {
		console.warn("WebDAV rate limiter unavailable", error);
		return true;
	}
}

type WebDavUser = { id: string; email: string; driveEnabled: boolean };

async function authenticateBasic(
	env: CloudflareEnv,
	request: Request,
): Promise<WebDavUser | "throttled" | null> {
	const auth = request.headers.get("authorization");
	if (!auth || !auth.toLowerCase().startsWith("basic ")) return null;
	let decoded: string;
	try {
		decoded = Buffer.from(auth.slice(6).trim(), "base64").toString("utf8");
	} catch {
		return null;
	}
	const colon = decoded.indexOf(":");
	if (colon <= 0) return null;
	const email = decoded.slice(0, colon).trim().toLowerCase();
	const password = decoded.slice(colon + 1);
	if (!email || !password) return null;

	const digest = await credentialDigest(email, password);
	if (!wasVerifiedRecently(digest) && !(await allowWebDavAuthGuess(env, request))) return "throttled";

	const db = getDb(env);
	const [user] = await db
		.select({ id: users.id, email: users.email, passwordHash: users.passwordHash, disabled: users.disabled, deletedAt: users.deletedAt, driveEnabled: users.driveEnabled })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	// Always pay the bcrypt cost, even for a missing or passwordless account.
	const passwordOk = verifyPassword(password, hasPasswordHash(user?.passwordHash) ? user.passwordHash : DUMMY_PASSWORD_HASH);
	if (!user || user.disabled || user.deletedAt) return null;
	if (passwordOk) {
		rememberVerified(digest);
		return { id: user.id, email: user.email, driveEnabled: user.driveEnabled };
	}
	// Also accept revocable Desktop / session tokens (enables WebDAV mount for OIDC SSO & Passkey users).
	const tokenUser = await getUserFromSession(env, password);
	if (tokenUser && tokenUser.id === user.id && !tokenUser.disabled && !tokenUser.deletedAt) {
		rememberVerified(digest);
		return { id: user.id, email: user.email, driveEnabled: user.driveEnabled };
	}
	return null;
}

/**
 * RFC 4331 quota properties for the root collection. Windows Explorer renders
 * its capacity bar from these two numbers and shows a full (red) disk when
 * they are missing or zero, so they are always sent: with a configured Drive
 * cap, available is what is left of it; unlimited accounts report a nominal
 * 1 TiB free (at least as much as already used, so the bar never looks full
 * just because the account outgrew the nominal value).
 */
export const WEBDAV_UNLIMITED_AVAILABLE_BYTES = 1024 * 1024 * 1024 * 1024;

export function webDavQuotaProps(storageLimit: number | null, storageUsed: number): { quotaAvailableBytes: number; quotaUsedBytes: number } {
	const used = Number.isFinite(storageUsed) && storageUsed > 0 ? Math.floor(storageUsed) : 0;
	if (storageLimit !== null && Number.isFinite(storageLimit) && storageLimit > 0) {
		return { quotaAvailableBytes: Math.max(0, Math.floor(storageLimit) - used), quotaUsedBytes: used };
	}
	return { quotaAvailableBytes: Math.max(WEBDAV_UNLIMITED_AVAILABLE_BYTES, used), quotaUsedBytes: used };
}

function propXml(
	href: string,
	entry: {
		isCollection: boolean;
		displayName: string;
		size?: number;
		contentType?: string;
		updatedAt: Date;
		quota?: { quotaAvailableBytes: number; quotaUsedBytes: number };
	},
): string {
	const typeXml = entry.isCollection ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>";
	const sizeXml = entry.isCollection ? "" : `<D:getcontentlength>${entry.size ?? 0}</D:getcontentlength>`;
	const ctXml = entry.isCollection ? "" : `<D:getcontenttype>${escapeXml(entry.contentType || "application/octet-stream")}</D:getcontenttype>`;
	const quotaXml = entry.quota
		? `<D:quota-available-bytes>${entry.quota.quotaAvailableBytes}</D:quota-available-bytes><D:quota-used-bytes>${entry.quota.quotaUsedBytes}</D:quota-used-bytes>`
		: "";
	return `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop>${typeXml}<D:displayname>${escapeXml(entry.displayName)}</D:displayname>${sizeXml}${ctXml}${quotaXml}<D:getlastmodified>${entry.updatedAt.toUTCString()}</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

/** Read a PUT body with a hard cap, so an oversized upload is refused while streaming instead of after buffering it whole. */
async function readBodyWithLimit(request: Request, limit: number): Promise<Uint8Array | null> {
	const declared = Number(request.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > limit) return null;
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

export async function handleDriveWebDavRequest(request: Request, env: CloudflareEnv): Promise<Response> {
	// Feature and module gates answer as if WebDAV did not exist, like the DAV switches.
	if (!(await isFeatureEnabled("webdav", env))) return new Response("Not Found", { status: 404 });
	if (!(await isWorkspaceModuleEnabled(env.DB, "drive"))) return new Response("Not Found", { status: 404 });

	if (request.method === "OPTIONS") {
		return new Response(null, {
			status: 204,
			headers: {
				Allow: ALLOW_METHODS,
				DAV: "1, 2",
				"MS-Author-Via": "DAV",
			},
		});
	}

	const user = await authenticateBasic(env, request);
	if (user === "throttled") return new Response("Too many attempts", { status: 429, headers: { "Retry-After": "60" } });
	if (!user) return unauthorized();
	if (!user.driveEnabled) return new Response("Drive is turned off for this account", { status: 403 });

	const url = new URL(request.url);
	const segments = parseWebDavSegments(url.pathname);
	if (!segments) return new Response("Bad Request", { status: 400 });
	const db = getDb(env);

	// Resolve path segments under the user's Drive items. A shared drive the
	// user belongs to also appears as a top-level folder (its root item), so
	// members reach its files over WebDAV too; an own folder of the same name
	// wins, and inside a shared drive children resolve regardless of owner
	// (files there are owned by the drive creator).
	let parentId: string | null = null;
	let currentItem: (typeof driveItems.$inferSelect) | null = null;
	let missingParent = false;
	let sharedRole: SharedDriveRole | null = null;
	let sharedRootId: string | null = null;
	const sharedDrives: SharedDrive[] = await listSharedDrivesForUser(env.DB, user.id, false).catch(() => [] as SharedDrive[]);
	const sharedByRootId = new Map(sharedDrives.map((drive) => [drive.id, drive]));

	for (let i = 0; i < segments.length; i += 1) {
		const seg = segments[i];
		let found: (typeof driveItems.$inferSelect) | undefined;
		if (sharedRootId) {
			[found] = await db
				.select()
				.from(driveItems)
				.where(and(eq(driveItems.parentId, parentId!), eq(driveItems.name, seg), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
				.limit(1);
		} else {
			[found] = await db
				.select()
				.from(driveItems)
				.where(
					and(
						eq(driveItems.ownerId, user.id),
						parentId ? eq(driveItems.parentId, parentId) : isNull(driveItems.parentId),
						eq(driveItems.name, seg),
						isNull(driveItems.trashedAt),
						isNull(driveItems.uploadId),
					),
				)
				.limit(1);
			if (!found && i === 0) {
				const drive = sharedDrives.find((entry) => entry.name === seg);
				if (drive) {
					[found] = await db
						.select()
						.from(driveItems)
						.where(and(eq(driveItems.id, drive.id), isNull(driveItems.trashedAt)))
						.limit(1);
				}
			}
			if (found && i === 0 && sharedByRootId.has(found.id)) {
				sharedRootId = found.id;
				sharedRole = sharedDriveRoleFor(sharedByRootId.get(found.id)!, user.id);
			}
		}

		if (!found) {
			if (i < segments.length - 1) missingParent = true;
			currentItem = null;
			break;
		}
		currentItem = found;
		parentId = found.id;
	}
	// Writes inside a shared drive need editor/manager; a viewer only reads.
	const sharedReadOnly = sharedRootId !== null && sharedRole === "viewer";

	if (request.method === "PROPFIND") {
		const depth = request.headers.get("depth") ?? "1";
		if (segments.length > 0 && !currentItem) {
			return new Response("Not Found", { status: 404 });
		}
		const baseHref = `${WEBDAV_PREFIX}/${segments.map(encodeURIComponent).join("/")}${segments.length && currentItem?.kind === "file" ? "" : segments.length ? "/" : ""}`;
		const responses: string[] = [];

		if (segments.length === 0) {
			// Root quota from the same cap PUT enforces (getDriveStorageLimit /
			// getDriveStorageUsed), so Explorer's capacity bar matches reality.
			// A failed lookup must not break listing the drive: fall back to the
			// unlimited shape rather than reporting a full disk.
			let quota = webDavQuotaProps(null, 0);
			try {
				const [storageLimit, storageUsed] = await Promise.all([getDriveStorageLimit(env), getDriveStorageUsed(db, user.id)]);
				quota = webDavQuotaProps(storageLimit, storageUsed);
			} catch (error) {
				console.warn("WebDAV quota lookup failed", error);
			}
			responses.push(propXml(`${WEBDAV_PREFIX}/`, { isCollection: true, displayName: "Open Workspace", updatedAt: new Date(), quota }));
			if (depth !== "0") {
				const children = await db
					.select()
					.from(driveItems)
					.where(and(eq(driveItems.ownerId, user.id), isNull(driveItems.parentId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)));
				for (const c of children) {
					const childHref = `${WEBDAV_PREFIX}/${encodeURIComponent(c.name)}${c.kind === "folder" ? "/" : ""}`;
					responses.push(propXml(childHref, { isCollection: c.kind === "folder", displayName: c.name, size: c.size, contentType: c.contentType, updatedAt: c.updatedAt }));
				}
				// Shared drives the user belongs to, unless the root is already
				// listed as an own folder or an own item shadows the name.
				const listedIds = new Set(children.map((c) => c.id));
				const listedNames = new Set(children.map((c) => c.name));
				for (const drive of sharedDrives) {
					if (listedIds.has(drive.id) || listedNames.has(drive.name)) continue;
					responses.push(propXml(`${WEBDAV_PREFIX}/${encodeURIComponent(drive.name)}/`, {
						isCollection: true, displayName: drive.name, updatedAt: new Date(drive.createdAt),
					}));
				}
			}
		} else if (currentItem) {
			responses.push(
				propXml(baseHref, {
					isCollection: currentItem.kind === "folder",
					displayName: currentItem.name,
					size: currentItem.size,
					contentType: currentItem.contentType,
					updatedAt: currentItem.updatedAt,
				}),
			);
			if (currentItem.kind === "folder" && depth !== "0") {
				const children = sharedRootId
					? await db.select().from(driveItems)
						.where(and(eq(driveItems.parentId, currentItem.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
					: await db.select().from(driveItems)
						.where(and(eq(driveItems.ownerId, user.id), eq(driveItems.parentId, currentItem.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)));
				for (const c of children) {
					const childHref = `${baseHref}${encodeURIComponent(c.name)}${c.kind === "folder" ? "/" : ""}`;
					responses.push(propXml(childHref, { isCollection: c.kind === "folder", displayName: c.name, size: c.size, contentType: c.contentType, updatedAt: c.updatedAt }));
				}
			}
		}

		const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`;
		return new Response(xml, {
			status: 207,
			headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
		});
	}

	if (request.method === "GET" || request.method === "HEAD") {
		if (!currentItem || currentItem.kind !== "file") return new Response("Not Found", { status: 404 });
		if (await isQuarantined(env, currentItem.id)) return new Response("Quarantined by the antivirus scan", { status: 403 });
		const key = currentItem.r2Key ?? driveObjectKey(currentItem.ownerId, currentItem.id);
		const obj = await env.BUCKET.get(key);
		if (!obj) return new Response("Not Found", { status: 404 });
		let plain: Uint8Array | null;
		try {
			plain = request.method === "HEAD" ? null : decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return new Response(error.message, { status: 503 });
			throw error;
		}
		return new Response(plain ? Buffer.from(plain) : null, {
			status: 200,
			headers: webDavFileHeaders(currentItem.name, currentItem.contentType, plain ? plain.byteLength : currentItem.size, currentItem.updatedAt),
		});
	}

	if (request.method === "MKCOL") {
		if (segments.length === 0 || missingParent) return new Response("Conflict", { status: 409 });
		if (currentItem) return new Response("Method Not Allowed", { status: 405 });
		if (sharedReadOnly) return new Response("Forbidden", { status: 403 });
		const name = segments[segments.length - 1]!;
		const id = newId("drv");
		const now = new Date();
		const parent = parentId ? await db.select().from(driveItems).where(eq(driveItems.id, parentId)).limit(1).then((rows) => rows[0] ?? null) : null;
		await db.insert(driveItems).values({
			id,
			// Inside a shared drive new items belong to the drive creator, like uploads.
			ownerId: sharedRootId && parent ? parent.ownerId : user.id,
			parentId,
			kind: "folder",
			name,
			size: 0,
			contentType: "inode/directory",
			createdAt: now,
			updatedAt: now,
		});
		return new Response(null, { status: 201 });
	}

	if (request.method === "PUT") {
		if (segments.length === 0 || missingParent) return new Response("Conflict", { status: 409 });
		if (currentItem?.kind === "folder") return new Response("Method Not Allowed", { status: 405 });
		if (sharedReadOnly) return new Response("Forbidden", { status: 403 });
		// The account whose storage/encryption policy a shared-drive write spends.
		const writeOwnerId: string = currentItem?.ownerId
			?? (sharedRootId && parentId
				? await db.select({ ownerId: driveItems.ownerId }).from(driveItems).where(eq(driveItems.id, parentId)).limit(1).then((rows) => rows[0]?.ownerId ?? user.id)
				: user.id);
		const name = segments[segments.length - 1]!;
		const uploadedBytes = await readBodyWithLimit(request, WEBDAV_MAX_PUT_BYTES);
		if (!uploadedBytes) return new Response("Payload Too Large", { status: 413 });
		// Store only the parsed essence: the header is uploader-controlled and is
		// echoed back on download and in PROPFIND.
		const contentType = getMimeEssence(request.headers.get("content-type")) ?? getMimeEssence(currentItem?.contentType) ?? "application/octet-stream";
		let pendingItemId: string | null = null;
		// A native `.open*` file's embedded metadata is rewritten to this
		// instance + this item (deterministically, so a mirror-sync
		// round-trip of an unchanged file stores identical bytes): a file
		// copied in from another instance cannot claim to belong there.
		const rawBytes = embedNativeFileMetadata(name, contentType, uploadedBytes, {
			instance: getPublicOrigin(env, request),
			fileId: currentItem?.id ?? (pendingItemId ??= newId("drv")),
		});

		// The per-user Drive cap, when the admin set one. Replacing a file only
		// spends the growth; size is the plaintext length on both paths below.
		const storageLimit = await getDriveStorageLimit(env);
		if (storageLimit !== null) {
			const used = await getDriveStorageUsed(db, writeOwnerId);
			if (used - (currentItem?.size ?? 0) + rawBytes.byteLength > storageLimit) {
				return new Response("Insufficient Storage", { status: 507 });
			}
		}

		const scan = await scanAndRecord(env, {
			source: "drive-upload", sourceId: currentItem?.id ?? (pendingItemId ??= newId("drv")), ownerId: writeOwnerId,
			filename: name, bytes: rawBytes,
		}).catch(() => null);
		if (scan?.actionTaken === "block") return new Response("Blocked by the antivirus scan", { status: 403 });
		let bytes: Uint8Array;
		try {
			const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
			bytes = shouldEncryptDriveForUser(encPolicy, writeOwnerId) ? encryptDriveBytes(rawBytes, env) : rawBytes;
		} catch (error) {
			if (isDriveEncryptionError(error)) return new Response(error.message, { status: 503 });
			throw error;
		}
		const now = new Date();

		if (currentItem) {
			const key = currentItem.r2Key ?? driveObjectKey(currentItem.ownerId, currentItem.id);
			await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
			await db
				.update(driveItems)
				.set({ size: rawBytes.byteLength, contentType, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
				.where(eq(driveItems.id, currentItem.id));
			await recordDriveVersion(env.DB, env.BUCKET, {
				itemId: currentItem.id,
				bytes,
				contentType,
				createdBy: user.id,
				ownerId: sharedRootId ? null : currentItem.ownerId,
				message: "Updated via WebDAV",
			}).catch(() => {});
			return new Response(null, { status: 204 });
		}

		const id = pendingItemId ?? newId("drv");
		const key = driveObjectKey(writeOwnerId, id);
		await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		await db.insert(driveItems).values({
			id,
			ownerId: writeOwnerId,
			parentId,
			kind: "file",
			name,
			r2Key: key,
			// Plaintext length, like the update path; the stored object may carry
			// 34 bytes of encryption overhead that are not the file's size.
			size: rawBytes.byteLength,
			contentType,
			createdAt: now,
			updatedAt: now,
		});
		await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: id,
			bytes,
			contentType,
			createdBy: user.id,
			ownerId: sharedRootId ? null : writeOwnerId,
			message: "Created via WebDAV",
		}).catch(() => {});
		return new Response(null, { status: 201 });
	}

	if (request.method === "DELETE") {
		if (!currentItem) return new Response("Not Found", { status: 404 });
		if (sharedReadOnly) return new Response("Forbidden", { status: 403 });
		// The shared-drive root itself is deleted from drive settings, not WebDAV.
		if (sharedRootId && currentItem.id === sharedRootId) return new Response("Forbidden", { status: 403 });
		await db.update(driveItems).set({ trashedAt: new Date() }).where(eq(driveItems.id, currentItem.id));
		return new Response(null, { status: 204 });
	}

	return new Response("Method Not Allowed", { status: 405, headers: { Allow: ALLOW_METHODS } });
}
