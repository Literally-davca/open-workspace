import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, driveUploadParts } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../../system/lib/drive/auth";
import { getDriveItem, getDriveRole, toDriveItemDtos } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { driveEncryptionKeyProblem, encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import { canEditDrive, DRIVE_MAX_PARTS, DRIVE_PART_BYTES, driveObjectKey } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { resolveUploadedRequest } from "@mailflare/plugin-sdk/host/lib/uploads/direct";
import type { DriveItemParams } from "../../items/[id]/types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { MAX_SCAN_BYTES, scanAndRecord } from "@mailflare/plugin-sdk/host/lib/scanning/service";
import { recordDriveVersionFromObject } from "@mailflare/plugin-sdk/host/lib/drive/versions";
import { indexDriveFileById } from "@mailflare/plugin-sdk/host/lib/drive-search/service";
import {
	NATIVE_METADATA_MAX_BYTES,
	embedNativeMetadata,
	nativeMetadataInstance,
	nativeMetadataKind,
} from "@mailflare/plugin-sdk/host/lib/workspace/files";

async function loadPending(request: Request, params: DriveItemParams["params"]) {
	const { id } = await params;
	const auth = await authorizeDrive(request, true);
	if (auth.error) return { error: auth.error } as const;
	const item = await getDriveItem(auth.db, id);
	const role = item ? await getDriveRole(auth.db, auth.user.id, item) : null;
	if (!item || !item.uploadId || !canEditDrive(role)) return { error: NextResponse.json({ error: "Upload not found" }, { status: 404 }) } as const;
	const upload = auth.env.BUCKET.resumeMultipartUpload(item.r2Key ?? driveObjectKey(item.ownerId, item.id), item.uploadId);
	return { ...auth, item, upload, role: role! } as const;
}

/** Uploads one part. The body is the raw bytes of the part. */
async function putHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadPending(request, params);
	if (ctx.error) return ctx.error;
	const partNumber = Number(new URL(request.url).searchParams.get("part"));
	const body = await resolveUploadedRequest(ctx.env, request, ctx.user.id, DRIVE_PART_BYTES);
	const length = Number(body.headers.get("content-length"));
	const partSize = ctx.item.uploadPartSize ?? 0;
	const total = partSize ? Math.ceil(ctx.item.size / partSize) : 0;
	if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > Math.min(total, DRIVE_MAX_PARTS)) return NextResponse.json({ error: "Invalid part number" }, { status: 400 });
	// R2 needs every part but the last to be the same size, and the size the client declared must add up.
	const expected = partNumber < total ? partSize : ctx.item.size - (total - 1) * partSize;
	if (!body.body || length !== expected) return NextResponse.json({ error: "Invalid part size" }, { status: 400 });
	const part = await ctx.upload.uploadPart(partNumber, body.body);
	await ctx.db.insert(driveUploadParts).values({ itemId: ctx.item.id, partNumber, etag: part.etag }).onConflictDoUpdate({ target: [driveUploadParts.itemId, driveUploadParts.partNumber], set: { etag: part.etag } });
	await ctx.db.update(driveItems).set({ updatedAt: new Date() }).where(eq(driveItems.id, ctx.item.id));
	return NextResponse.json({ partNumber, etag: part.etag });
}

/** Finishes the upload from the recorded parts and makes the file visible. */
async function postHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadPending(request, params);
	if (ctx.error) return ctx.error;
	const parts = await ctx.db.select({ partNumber: driveUploadParts.partNumber, etag: driveUploadParts.etag }).from(driveUploadParts).where(eq(driveUploadParts.itemId, ctx.item.id));
	const total = ctx.item.uploadPartSize ? Math.ceil(ctx.item.size / ctx.item.uploadPartSize) : 0;
	if (!total || parts.length !== total) return NextResponse.json({ error: "Some parts are missing" }, { status: 409 });
	// Policy/key check BEFORE completing the multipart upload, while the
	// upload can still be retried: fail closed instead of storing plaintext.
	let encPolicyPrecheck;
	try {
		encPolicyPrecheck = await getDriveEncryptionPolicy(ctx.env.DB, { forWrite: true });
		if (shouldEncryptDriveForUser(encPolicyPrecheck, ctx.item.ownerId)) {
			const problem = driveEncryptionKeyProblem(ctx.env);
			if (problem) return NextResponse.json({ error: problem }, { status: 503 });
		}
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}
	let object;
	try { object = await ctx.upload.complete(parts); }
	catch { return NextResponse.json({ error: "Could not complete the upload" }, { status: 400 }); }
	let plaintextSize = object.size;
	const key = ctx.item.r2Key ?? driveObjectKey(ctx.item.ownerId, ctx.item.id);
	// A native `.open*` upload may carry another instance's embedded
	// metadata; it is replaced with this instance + the new item id below,
	// so the stored file can never claim to belong elsewhere.
	const nativeKind = nativeMetadataKind(ctx.item.name, ctx.item.contentType ?? "");
	// Scan the plaintext before any encryption; a "block" verdict deletes the upload.
	// Files over the scan limit are not buffered just to be skipped (encryption still needs the bytes).
	const needsBytes = plaintextSize <= MAX_SCAN_BYTES
		|| shouldEncryptDriveForUser(encPolicyPrecheck, ctx.item.ownerId)
		|| (nativeKind !== null && plaintextSize <= NATIVE_METADATA_MAX_BYTES);
	const storedObject = needsBytes ? await ctx.env.BUCKET.get(key) : null;
	if (storedObject) {
		const plain = new Uint8Array(await storedObject.arrayBuffer());
		const scan = await scanAndRecord(ctx.env, {
			source: "drive-upload", sourceId: ctx.item.id, ownerId: ctx.item.ownerId,
			filename: ctx.item.name, contentType: ctx.item.contentType ?? undefined, bytes: plain,
		}).catch(() => null);
		if (scan?.actionTaken === "block") {
			await ctx.env.BUCKET.delete(key).catch(() => undefined);
			await ctx.db.delete(driveUploadParts).where(eq(driveUploadParts.itemId, ctx.item.id));
			await ctx.db.delete(driveItems).where(eq(driveItems.id, ctx.item.id));
			return NextResponse.json({ error: "This file was blocked by the antivirus scan.", scan: { verdict: scan.verdict, detail: scan.detail } }, { status: 422 });
		}
		let storedPlain: Uint8Array = plain;
		if (nativeKind && plain.byteLength <= NATIVE_METADATA_MAX_BYTES) {
			storedPlain = embedNativeMetadata(nativeKind, plain, {
				instance: nativeMetadataInstance(ctx.env.APP_URL, request),
				fileId: ctx.item.id,
			});
			plaintextSize = storedPlain.byteLength;
		}
		if (shouldEncryptDriveForUser(encPolicyPrecheck, ctx.item.ownerId)) {
			let encrypted: Uint8Array;
			try {
				encrypted = encryptDriveBytes(storedPlain, ctx.env);
			} catch (error) {
				if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
				throw error;
			}
			await ctx.env.BUCKET.put(key, encrypted, {
				httpMetadata: { contentType: ctx.item.contentType || "application/octet-stream" },
			});
		} else if (storedPlain !== plain) {
			await ctx.env.BUCKET.put(key, storedPlain, {
				httpMetadata: { contentType: ctx.item.contentType || "application/octet-stream" },
			});
		}
	}
	const row = { ...ctx.item, size: plaintextSize, uploadId: null, uploadPartSize: null, uploadFingerprint: null, updatedAt: new Date() };
	await ctx.db.update(driveItems).set({ size: row.size, uploadId: null, uploadPartSize: null, uploadFingerprint: null, updatedAt: row.updatedAt, revision: sql`${driveItems.revision} + 1` }).where(eq(driveItems.id, ctx.item.id));
	await ctx.db.delete(driveUploadParts).where(eq(driveUploadParts.itemId, ctx.item.id));
	// Every uploaded file starts its version history, whatever its type.
	await recordDriveVersionFromObject(ctx.env.DB, ctx.env.BUCKET, {
		itemId: ctx.item.id, objectKey: key, contentType: ctx.item.contentType || "application/octet-stream",
		createdBy: ctx.user.id, ownerId: ctx.item.ownerId, message: "Uploaded",
	}).catch(() => null);
	// Full-text index the new file right away; the background sweep is the
	// backstop if this isolate goes away before extraction finishes.
	void indexDriveFileById(ctx.env, ctx.item.id).catch(() => undefined);
	const [item] = await toDriveItemDtos(ctx.db, [row], ctx.user.id, () => ctx.role);
	return NextResponse.json({ item });
}

/** Abandons an upload and discards what was sent. */
async function deleteHandler(request: Request, { params }: DriveItemParams) {
	const ctx = await loadPending(request, params);
	if (ctx.error) return ctx.error;
	await ctx.upload.abort().catch(() => undefined);
	await ctx.db.delete(driveUploadParts).where(eq(driveUploadParts.itemId, ctx.item.id));
	await ctx.db.delete(driveItems).where(eq(driveItems.id, ctx.item.id));
	return NextResponse.json({ ok: true });
}

export const POST = appGate("app-drive", postHandler);
export const PUT = appGate("app-drive", putHandler);
export const DELETE = appGate("app-drive", deleteHandler);
