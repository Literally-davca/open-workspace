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

async function findAnySavedItem(db: Parameters<typeof toDriveItemDtos>[0], ownerId: string, attachment: { id: string; r2Key: string }) {
	return (await findSavedItem(db, ownerId, attachment.r2Key))
		?? (await findSavedItem(db, ownerId, encryptedSavedKey(ownerId, attachment.id)));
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

	// Copies the attachment object to a Drive-owned key, encrypted. Returns the
	// new key, or a Response describing why the save was refused.
	async function encryptedCopyKey(): Promise<string | Response> {
		if (attachment.size > DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES) {
			return NextResponse.json({
				error: "This attachment is too large to encrypt while saving and your account requires Drive encryption, so it was not saved unencrypted. Download it and upload it to Drive instead.",
			}, { status: 413 });
		}
		const object = await env.BUCKET.get(attachment.r2Key);
		if (!object) return NextResponse.json({ error: "File not found" }, { status: 404 });
		try {
			const raw = new Uint8Array(await object.arrayBuffer());
			const plain = hasEncryptedDriveMagic(raw) ? decryptDriveBytes(raw, env) : raw;
			const key = encryptedSavedKey(user.id, attachment.id);
			await env.BUCKET.put(key, encryptDriveBytes(plain, env), { httpMetadata: { contentType: attachment.contentType } });
			return key;
		} catch (error) {
			if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
			throw error;
		}
	}

	const existing = await findAnySavedItem(db, user.id, attachment);
	if (existing) {
		let row = existing;
		if (needsEncryption && existing.r2Key === attachment.r2Key) {
			// Saved earlier as a plaintext pointer: migrate this item to its own
			// encrypted copy so the policy actually holds for the Drive file.
			const key = await encryptedCopyKey();
			if (key instanceof Response) return key;
			row = { ...existing, r2Key: key, trashedAt: null, updatedAt: new Date() };
			try {
				await db.update(driveItems).set({ r2Key: key, trashedAt: null, updatedAt: row.updatedAt }).where(eq(driveItems.id, existing.id));
			} catch (error) {
				await env.BUCKET.delete(key).catch(() => undefined);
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
	if (needsEncryption) {
		const key = await encryptedCopyKey();
		if (key instanceof Response) return key;
		r2Key = key;
	}
	const row: typeof driveItems.$inferSelect = {
		id: itemId,
		ownerId: user.id,
		parentId: null,
		kind: "file",
		name: normalizeDriveName(attachment.filename) ?? "attachment",
		r2Key,
		size: attachment.size,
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
		if (needsEncryption) await env.BUCKET.delete(r2Key).catch(() => undefined);
		throw error;
	}
	const [item] = await toDriveItemDtos(db, [row], user.id, () => "owner");
	return NextResponse.json({ item });
}

export const GET = appGate("app-drive", getHandler);
export const POST = appGate("app-drive", postHandler);
