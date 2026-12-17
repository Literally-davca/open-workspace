import { NextResponse } from "next/server";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../../../system/lib/drive/auth";
import { getDriveItem, getDriveRole, toDriveItemDtos } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { driveObjectKey, normalizeDriveName } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import type { DriveItemParams } from "../types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import {
	decryptDriveBytes, DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES, encryptDriveBytes,
	getDriveEncryptionPolicy, hasEncryptedDriveMagic, isDriveEncryptionError, shouldEncryptDriveForUser,
} from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import { isQuarantined } from "@mailflare/plugin-sdk/host/lib/scanning/store";
import { recordDriveVersionFromObject } from "@mailflare/plugin-sdk/host/lib/drive/versions";
import {
	NATIVE_METADATA_MAX_BYTES,
	embedNativeMetadata,
	nativeMetadataInstance,
	nativeMetadataKind,
} from "@mailflare/plugin-sdk/host/lib/workspace/files";

/**
 * Makes a copy of a file in the caller's own Drive (same folder for their own files, My Drive root
 * for files shared with them). Anyone who may open the file may copy it, like downloading it.
 * Normally the stored object is copied byte for byte to a new key: an EPENC1 payload is
 * self-contained (magic + IV + tag, one server-wide key), so the copy decrypts exactly like
 * the original, and later edits to either file never touch the other. When the caller's
 * encryption policy requires encryption, the copy is instead (re-)encrypted with the current
 * dedicated key — a plaintext (or legacy-key) source must not stay plaintext/weak in the
 * caller's Drive. That transform buffers the file, so above
 * DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES an already-encrypted source is copied byte for byte
 * and a plaintext source is refused (413) rather than stored against policy.
 * Quarantined files cannot be copied at all. Shares and comments are not copied;
 * the copy starts a fresh version history with the copied content.
 *
 * A native `.open*` copy is the other exception to byte-for-byte: its
 * embedded metadata names the original item, so within the metadata size
 * cap the copy is buffered and re-embedded with the copy's own id (an
 * encrypted source stays encrypted). Above the cap the copy keeps the
 * original's metadata until its next save/download rewrites it.
 */
async function postHandler(request: Request, { params }: DriveItemParams) {
	const { id } = await params;
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const item = await getDriveItem(db, id);
	const role = item ? await getDriveRole(db, user.id, item) : null;
	if (!item || !role) return NextResponse.json({ error: "Not found" }, { status: 404 });
	if (item.kind !== "file" || item.uploadId) return NextResponse.json({ error: "Only files can be copied" }, { status: 400 });
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan and cannot be copied. An administrator can release it in Admin → Scanning." }, { status: 403 });
	}

	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, user.id)) + item.size > limit) {
		return NextResponse.json({ error: "Not enough Drive storage left for this file" }, { status: 413 });
	}

	const body = await request.json().catch(() => ({})) as { name?: unknown };
	const name = normalizeDriveName(body.name) ?? normalizeDriveName(`Copy of ${item.name}`) ?? item.name;

	// Keep the copy beside the original only when that folder is the caller's own.
	let parentId: string | null = null;
	if (item.ownerId === user.id && item.parentId) {
		const parent = await getDriveItem(db, item.parentId);
		if (parent?.kind === "folder" && parent.ownerId === user.id && !parent.trashedAt) parentId = parent.id;
	}

	const sourceKey = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const object = await env.BUCKET.get(sourceKey);
	if (!object) return NextResponse.json({ error: "File not found" }, { status: 404 });

	const copyId = newId("drv");
	const nativeKind = nativeMetadataKind(item.name, item.contentType ?? "");
	let copyBody: ReadableStream | Uint8Array = object.body;
	let copySize = item.size;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		const mustEncrypt = shouldEncryptDriveForUser(encPolicy, user.id);
		if (nativeKind && object.size <= NATIVE_METADATA_MAX_BYTES + 1024) {
			const raw = new Uint8Array(await object.arrayBuffer());
			const sourceEncrypted = hasEncryptedDriveMagic(raw);
			const plain = sourceEncrypted ? decryptDriveBytes(raw, env) : raw;
			if (plain.byteLength <= NATIVE_METADATA_MAX_BYTES) {
				const embedded = embedNativeMetadata(nativeKind, plain, {
					instance: nativeMetadataInstance(env.APP_URL, request),
					fileId: copyId,
				});
				copySize = embedded.byteLength;
				// Never downgrade: an encrypted source (or a policy that
				// requires encryption) keeps the copy encrypted.
				copyBody = mustEncrypt || sourceEncrypted ? encryptDriveBytes(embedded, env) : embedded;
			} else if (mustEncrypt) {
				copyBody = encryptDriveBytes(plain, env);
			} else {
				// Just over the metadata cap: copy the buffered original
				// (the object stream is already consumed).
				copyBody = raw;
			}
		} else if (mustEncrypt) {
			if (object.size <= DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES + 1024) {
				const raw = new Uint8Array(await object.arrayBuffer());
				const plain = hasEncryptedDriveMagic(raw) ? decryptDriveBytes(raw, env) : raw;
				copyBody = encryptDriveBytes(plain, env);
			} else {
				const head = await env.BUCKET.get(sourceKey, { range: { offset: 0, length: 6 } });
				const headBytes = head ? new Uint8Array(await head.arrayBuffer()) : new Uint8Array();
				if (!hasEncryptedDriveMagic(headBytes)) {
					return NextResponse.json({
						error: "This file is too large to encrypt while copying and your account requires Drive encryption, so the copy was refused instead of storing it unencrypted. Download it and upload it again, or ask an administrator.",
					}, { status: 413 });
				}
				// Already encrypted: byte-for-byte copy keeps it encrypted.
			}
		}
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}

	const key = driveObjectKey(user.id, copyId);
	await env.BUCKET.put(key, copyBody, { httpMetadata: { contentType: item.contentType } });
	const now = new Date();
	const row: typeof driveItems.$inferSelect = {
		id: copyId, ownerId: user.id, parentId, kind: "file", name, r2Key: key, size: copySize,
		contentType: item.contentType, uploadId: null, uploadPartSize: null, uploadFingerprint: null,
		linkToken: null, revision: 0, trashedAt: null, createdAt: now, updatedAt: now,
	};
	try {
		await db.insert(driveItems).values(row);
	} catch (error) {
		await env.BUCKET.delete(key);
		throw error;
	}
	// The copy starts its own history with the copied content.
	await recordDriveVersionFromObject(env.DB, env.BUCKET, {
		itemId: copyId, objectKey: key, contentType: item.contentType,
		createdBy: user.id, ownerId: user.id, message: "Copied",
	}).catch(() => null);
	const [copy] = await toDriveItemDtos(db, [row], user.id, () => "owner");
	return NextResponse.json({ item: copy }, { status: 201 });
}

export const POST = appGate("app-drive", postHandler);
