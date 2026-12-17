import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../../../../system/lib/drive/auth";
import { toDriveItemDtos } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import { DRIVE_MAX_FILE_BYTES, normalizeDriveName } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { getAttachmentForUser } from "@mailflare/plugin-sdk/host/lib/email/attachments";
import type { SaveToDriveRouteParams } from "./types";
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

/** The user's Drive item that already points at this attachment's object, if any. */
async function findSavedItem(db: Parameters<typeof toDriveItemDtos>[0], ownerId: string, r2Key: string) {
	const [row] = await db
		.select()
		.from(driveItems)
		.where(and(eq(driveItems.ownerId, ownerId), eq(driveItems.r2Key, r2Key), eq(driveItems.kind, "file")))
		.limit(1);
	return row ?? null;
}

/**
 * Deterministic key of the encrypted copy made when the owner's policy requires
 * encryption, so a repeated save finds the existing item instead of duplicating
 * it (the item no longer points at the attachment object).
 */
function encryptedSavedKey(ownerId: string, attachmentId: string): string {
	return `drive/${ownerId}/saved-${attachmentId}`;
}

/**
 * Deterministic key of the copy made for a native `.open*` attachment: the
 * shared attachment object must not be rewritten (the email keeps its own
 * bytes, possibly claiming another instance), so the Drive item gets its
 * own copy with metadata rewritten to this instance and item.
 */
function nativeSavedKey(ownerId: string, attachmentId: string): string {
	return `drive/${ownerId}/saved-native-${attachmentId}`;
}

async function findAnySavedItem(db: Parameters<typeof toDriveItemDtos>[0], ownerId: string, attachment: { id: string; r2Key: string }) {
	return (await findSavedItem(db, ownerId, attachment.r2Key))
		?? (await findSavedItem(db, ownerId, encryptedSavedKey(ownerId, attachment.id)))
		?? (await findSavedItem(db, ownerId, nativeSavedKey(ownerId, attachment.id)));
}

/** Whether this attachment is already in the user's Drive, so the viewer can disable the button. */
async function getHandler(request: Request, { params }: SaveToDriveRouteParams) {
	const auth = await authorizeDrive(request, false);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;

	const { attachmentId, messageId } = await params;
	const result = await getAttachmentForUser(env, user, messageId, attachmentId);
	if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const row = await findAnySavedItem(db, user.id, result.attachment);
	if (!row || row.trashedAt) return NextResponse.json({ saved: false });
	return NextResponse.json({ saved: true, itemId: row.id });
}

/**
 * Adds an attachment to the user's own Drive at the root. Normally without copying it: the Drive
 * item points at the attachment's stored object, so one file backs both. The object is only
 * removed once neither the email attachment nor a Drive item uses it (see
 * `deleteUnreferencedObjects`), so deleting either side never breaks the other. Saving again
 * returns the existing item, and a copy the user trashed is restored.
 *
 * Exception: when the user's encryption policy requires encryption, pointing at the plaintext
 * attachment object would store the Drive file unencrypted against policy, so the object is
 * copied to a Drive-owned key and encrypted (buffered, hence the transform size limit; above
 * it the save is refused rather than stored plaintext). An item saved earlier as a plaintext
 * pointer is migrated to an encrypted copy on the next save. Quarantined attachments cannot
 * be saved at all.
 *
 * A native `.open*` attachment is also copied (within the metadata size cap): its embedded
 * metadata may name another instance/item, and the shared attachment object must not be
 * rewritten, so the Drive copy carries metadata for this instance and item instead.
 */
async function postHandler(request: Request, { params }: SaveToDriveRouteParams) {
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;

	const { attachmentId, messageId } = await params;
	const result = await getAttachmentForUser(env, user, messageId, attachmentId);
	if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const { attachment } = result;

	if (await isQuarantined(env, attachment.id)) {
		return NextResponse.json({ error: "This attachment is quarantined by the antivirus scan and cannot be saved to Drive. An administrator can release it in Admin → Scanning." }, { status: 403 });
	}

	let needsEncryption: boolean;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		needsEncryption = shouldEncryptDriveForUser(encPolicy, user.id);
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}

	const nativeKind = nativeMetadataKind(attachment.filename, attachment.contentType ?? "");
	// Plaintext with this instance's metadata embedded for `itemId`, when the
	// attachment is a native file within the metadata size cap.
	const embedForItem = (plain: Uint8Array, itemId: string): Uint8Array =>
		nativeKind && plain.byteLength <= NATIVE_METADATA_MAX_BYTES
			? embedNativeMetadata(nativeKind, plain, {
				instance: nativeMetadataInstance(env.APP_URL, request),
				fileId: itemId,
			})
			: plain;

	// Copies the attachment object to a Drive-owned key, encrypted. Returns the
	// new key and plaintext size, or a Response describing why the save was refused.
	async function encryptedCopyKey(itemId: string): Promise<{ key: string; size: number } | Response> {
		if (attachment.size > DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES) {
			return NextResponse.json({
				error: "This attachment is too large to encrypt while saving and your account requires Drive encryption, so it was not saved unencrypted. Download it and upload it to Drive instead.",
			}, { status: 413 });
		}
		const object = await env.BUCKET.get(attachment.r2Key);
		if (!object) return NextResponse.json({ error: "File not found" }, { status: 404 });
		try {
			const raw = new Uint8Array(await object.arrayBuffer());
			const plain = embedForItem(hasEncryptedDriveMagic(raw) ? decryptDriveBytes(raw, env) : raw, itemId);
			const key = encryptedSavedKey(user.id, attachment.id);
			await env.BUCKET.put(key, encryptDriveBytes(plain, env), { httpMetadata: { contentType: attachment.contentType } });
			return { key, size: plain.byteLength };
		} catch (error) {
			if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
			throw error;
		}
	}

	// Copies a native attachment to a Drive-owned key with metadata rewritten
	// for `itemId` (an encrypted source stays encrypted). Returns the new key
	// and plaintext size, or a Response describing why the save was refused.
	async function nativeCopyKey(itemId: string): Promise<{ key: string; size: number } | Response> {
		const object = await env.BUCKET.get(attachment.r2Key);
		if (!object) return NextResponse.json({ error: "File not found" }, { status: 404 });
		try {
			const raw = new Uint8Array(await object.arrayBuffer());
			const sourceEncrypted = hasEncryptedDriveMagic(raw);
			const plain = embedForItem(sourceEncrypted ? decryptDriveBytes(raw, env) : raw, itemId);
			const key = nativeSavedKey(user.id, attachment.id);
			await env.BUCKET.put(key, sourceEncrypted ? encryptDriveBytes(plain, env) : plain, {
				httpMetadata: { contentType: attachment.contentType },
			});
			return { key, size: plain.byteLength };
		} catch (error) {
			if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
			throw error;
		}
	}

	const existing = await findAnySavedItem(db, user.id, attachment);
	if (existing) {
		let row = existing;
		if (needsEncryption && existing.r2Key !== encryptedSavedKey(user.id, attachment.id)) {
			// Saved earlier as a plaintext pointer (or native copy): migrate
			// this item to its own encrypted copy so the policy actually
			// holds for the Drive file.
			const copied = await encryptedCopyKey(existing.id);
			if (copied instanceof Response) return copied;
			row = { ...existing, r2Key: copied.key, size: copied.size, trashedAt: null, updatedAt: new Date() };
			try {
				await db.update(driveItems).set({ r2Key: copied.key, size: copied.size, trashedAt: null, updatedAt: row.updatedAt }).where(eq(driveItems.id, existing.id));
			} catch (error) {
				await env.BUCKET.delete(copied.key).catch(() => undefined);
				throw error;
			}
		} else if (nativeKind && existing.r2Key === attachment.r2Key && attachment.size <= NATIVE_METADATA_MAX_BYTES) {
			// Saved earlier as a pointer at the attachment object: migrate to
			// a native copy so the Drive file's metadata names this item.
			const copied = await nativeCopyKey(existing.id);
			if (copied instanceof Response) return copied;
			row = { ...existing, r2Key: copied.key, size: copied.size, trashedAt: null, updatedAt: new Date() };
			try {
				await db.update(driveItems).set({ r2Key: copied.key, size: copied.size, trashedAt: null, updatedAt: row.updatedAt }).where(eq(driveItems.id, existing.id));
			} catch (error) {
				await env.BUCKET.delete(copied.key).catch(() => undefined);
				throw error;
			}
		} else if (existing.trashedAt) {
			row = { ...existing, trashedAt: null, updatedAt: new Date() };
			await db.update(driveItems).set({ trashedAt: null, updatedAt: row.updatedAt }).where(eq(driveItems.id, existing.id));
		}
		const [item] = await toDriveItemDtos(db, [row], user.id, () => "owner");
		return NextResponse.json({ item, alreadySaved: true });
	}

	if (attachment.size > DRIVE_MAX_FILE_BYTES) return NextResponse.json({ error: "File is too large" }, { status: 413 });
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, user.id)) + attachment.size > limit) {
		return NextResponse.json({ error: "Not enough Drive storage left for this file" }, { status: 413 });
	}

	const now = new Date();
	const itemId = newId("drv");
	let r2Key = attachment.r2Key;
	let size = attachment.size;
	let createdCopy = false;
	if (needsEncryption) {
		const copied = await encryptedCopyKey(itemId);
		if (copied instanceof Response) return copied;
		r2Key = copied.key;
		size = copied.size;
		createdCopy = true;
	} else if (nativeKind && attachment.size <= NATIVE_METADATA_MAX_BYTES) {
		const copied = await nativeCopyKey(itemId);
		if (copied instanceof Response) return copied;
		r2Key = copied.key;
		size = copied.size;
		createdCopy = true;
	}
	const row: typeof driveItems.$inferSelect = {
		id: itemId,
		ownerId: user.id,
		parentId: null,
		kind: "file",
		name: normalizeDriveName(attachment.filename) ?? "attachment",
		r2Key,
		size,
		contentType: attachment.contentType,
		uploadId: null,
		uploadPartSize: null,
		uploadFingerprint: null,
		linkToken: null,
		revision: 0,
		trashedAt: null,
		createdAt: now,
		updatedAt: now,
	};
	try {
		await db.insert(driveItems).values(row);
	} catch (error) {
		if (createdCopy) await env.BUCKET.delete(r2Key).catch(() => undefined);
		throw error;
	}
	await recordDriveVersionFromObject(env.DB, env.BUCKET, {
		itemId, objectKey: r2Key, contentType: attachment.contentType,
		createdBy: user.id, ownerId: user.id, message: "Saved from mail",
	}).catch(() => null);
	const [item] = await toDriveItemDtos(db, [row], user.id, () => "owner");
	return NextResponse.json({ item });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
