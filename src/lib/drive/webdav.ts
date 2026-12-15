import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { getUserFromSession } from "@/lib/auth/session";
import { driveObjectKey } from "@/lib/drive/utils";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";
import { recordDriveVersion } from "@/lib/drive/versions";
import { newId } from "@/lib/ids";

const WEBDAV_PREFIX = "/webdav";
const ALLOW_METHODS = "OPTIONS, PROPFIND, GET, HEAD, PUT, MKCOL, DELETE";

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

async function authenticateBasic(env: CloudflareEnv, request: Request): Promise<{ id: string; email: string } | null> {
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

	const db = getDb(env);
	const [user] = await db
		.select({ id: users.id, email: users.email, passwordHash: users.passwordHash, disabled: users.disabled, deletedAt: users.deletedAt })
		.from(users)
		.where(eq(users.email, email))
		.limit(1);
	if (!user || user.disabled || user.deletedAt) return null;
	if (verifyPassword(password, user.passwordHash)) {
		return { id: user.id, email: user.email };
	}
	// Also accept revocable Desktop / session tokens (enables WebDAV mount for OIDC SSO & Passkey users).
	const tokenUser = await getUserFromSession(env, password);
	if (tokenUser && tokenUser.id === user.id && !tokenUser.disabled && !tokenUser.deletedAt) {
		return { id: user.id, email: user.email };
	}
	return null;
}

function parseSegments(pathname: string): string[] {
	const rest = pathname.slice(WEBDAV_PREFIX.length);
	return rest
		.split("/")
		.filter(Boolean)
		.map((s) => decodeURIComponent(s));
}

function propXml(href: string, entry: { isCollection: boolean; displayName: string; size?: number; contentType?: string; updatedAt: Date }): string {
	const typeXml = entry.isCollection ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>";
	const sizeXml = entry.isCollection ? "" : `<D:getcontentlength>${entry.size ?? 0}</D:getcontentlength>`;
	const ctXml = entry.isCollection ? "" : `<D:getcontenttype>${escapeXml(entry.contentType || "application/octet-stream")}</D:getcontenttype>`;
	return `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop>${typeXml}<D:displayname>${escapeXml(entry.displayName)}</D:displayname>${sizeXml}${ctXml}<D:getlastmodified>${entry.updatedAt.toUTCString()}</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

export async function handleDriveWebDavRequest(request: Request, env: CloudflareEnv): Promise<Response> {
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
	if (!user) return unauthorized();

	const url = new URL(request.url);
	const segments = parseSegments(url.pathname);
	const db = getDb(env);

	// Resolve path segments under user's Drive items.
	let parentId: string | null = null;
	let currentItem: (typeof driveItems.$inferSelect) | null = null;
	let missingParent = false;

	for (let i = 0; i < segments.length; i += 1) {
		const seg = segments[i];
		const [found] = await db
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

		if (!found) {
			if (i < segments.length - 1) missingParent = true;
			currentItem = null;
			break;
		}
		currentItem = found;
		parentId = found.id;
	}

	if (request.method === "PROPFIND") {
		const depth = request.headers.get("depth") ?? "1";
		if (segments.length > 0 && !currentItem) {
			return new Response("Not Found", { status: 404 });
		}
		const baseHref = `${WEBDAV_PREFIX}/${segments.map(encodeURIComponent).join("/")}${segments.length && currentItem?.kind === "file" ? "" : segments.length ? "/" : ""}`;
		const responses: string[] = [];

		if (segments.length === 0) {
			responses.push(propXml(`${WEBDAV_PREFIX}/`, { isCollection: true, displayName: "Open Workspace Drive", updatedAt: new Date() }));
			if (depth !== "0") {
				const children = await db
					.select()
					.from(driveItems)
					.where(and(eq(driveItems.ownerId, user.id), isNull(driveItems.parentId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)));
				for (const c of children) {
					const childHref = `${WEBDAV_PREFIX}/${encodeURIComponent(c.name)}${c.kind === "folder" ? "/" : ""}`;
					responses.push(propXml(childHref, { isCollection: c.kind === "folder", displayName: c.name, size: c.size, contentType: c.contentType, updatedAt: c.updatedAt }));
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
				const children = await db
					.select()
					.from(driveItems)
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
			headers: { "Content-Type": "application/xml; charset=utf-8" },
		});
	}

	if (request.method === "GET" || request.method === "HEAD") {
		if (!currentItem || currentItem.kind !== "file") return new Response("Not Found", { status: 404 });
		if (await isQuarantined(env, currentItem.id)) return new Response("Quarantined by the antivirus scan", { status: 403 });
		const key = currentItem.r2Key ?? driveObjectKey(currentItem.ownerId, currentItem.id);
		const obj = await env.BUCKET.get(key);
		if (!obj) return new Response("Not Found", { status: 404 });
		const plain = request.method === "HEAD" ? null : decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
		return new Response(plain ? Buffer.from(plain) : null, {
			status: 200,
			headers: {
				"Content-Type": currentItem.contentType || "application/octet-stream",
				"Content-Length": String(plain ? plain.byteLength : currentItem.size),
				"Last-Modified": currentItem.updatedAt.toUTCString(),
			},
		});
	}

	if (request.method === "MKCOL") {
		if (segments.length === 0 || missingParent) return new Response("Conflict", { status: 409 });
		if (currentItem) return new Response("Method Not Allowed", { status: 405 });
		const name = segments[segments.length - 1];
		const id = newId("drv");
		const now = new Date();
		await db.insert(driveItems).values({
			id,
			ownerId: user.id,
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
		const name = segments[segments.length - 1];
		const rawBytes = new Uint8Array(await request.arrayBuffer());
		let pendingItemId: string | null = null;
		const scan = await scanAndRecord(env, {
			source: "drive-upload", sourceId: currentItem?.id ?? (pendingItemId ??= newId("drv")), ownerId: user.id,
			filename: name, bytes: rawBytes,
		}).catch(() => null);
		if (scan?.actionTaken === "block") return new Response("Blocked by the antivirus scan", { status: 403 });
		const encPolicy = await getDriveEncryptionPolicy(env.DB);
		const bytes = shouldEncryptDriveForUser(encPolicy, user.id) ? encryptDriveBytes(rawBytes, env) : rawBytes;
		const contentType = request.headers.get("content-type") || currentItem?.contentType || "application/octet-stream";
		const now = new Date();

		if (currentItem) {
			const key = currentItem.r2Key ?? driveObjectKey(user.id, currentItem.id);
			await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
			await db
				.update(driveItems)
				.set({ size: rawBytes.byteLength, contentType, updatedAt: now })
				.where(eq(driveItems.id, currentItem.id));
			await recordDriveVersion(env.DB, env.BUCKET, {
				itemId: currentItem.id,
				bytes,
				contentType,
				createdBy: user.id,
				message: "Updated via WebDAV",
			}).catch(() => {});
			return new Response(null, { status: 204 });
		}

		const id = pendingItemId ?? newId("drv");
		const key = driveObjectKey(user.id, id);
		await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
		await db.insert(driveItems).values({
			id,
			ownerId: user.id,
			parentId,
			kind: "file",
			name,
			r2Key: key,
			size: bytes.byteLength,
			contentType,
			createdAt: now,
			updatedAt: now,
		});
		await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: id,
			bytes,
			contentType,
			createdBy: user.id,
			message: "Created via WebDAV",
		}).catch(() => {});
		return new Response(null, { status: 201 });
	}

	if (request.method === "DELETE") {
		if (!currentItem) return new Response("Not Found", { status: 404 });
		await db.update(driveItems).set({ trashedAt: new Date() }).where(eq(driveItems.id, currentItem.id));
		return new Response(null, { status: 204 });
	}

	return new Response("Method Not Allowed", { status: 405, headers: { Allow: ALLOW_METHODS } });
}
