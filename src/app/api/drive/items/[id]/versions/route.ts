import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { listDriveVersions, recordDriveVersion } from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";
import {
	decryptDriveBytes, DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES, encryptDriveBytes,
	getDriveEncryptionPolicy, hasEncryptedDriveMagic, isDriveEncryptionError, shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { MAX_SCAN_BYTES, scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";

type Params = { params: Promise<{ id: string }> };

const restoreSchema = z.object({
	versionId: z.string().min(1),
});

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file") {
		return NextResponse.json({ error: "File not found" }, { status: 404 });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!role) {
		return NextResponse.json({ error: "File not found" }, { status: 404 });
	}

	const versions = await listDriveVersions(env.DB, id);
	return NextResponse.json({ versions }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file") {
		return NextResponse.json({ error: "File not found" }, { status: 404 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "File not found" }, { status: 404 });
	}
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning." }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = restoreSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "versionId is required" }, { status: 400 });
	}

	const versions = await listDriveVersions(env.DB, id);
	const target = versions.find((v) => v.id === parsed.data.versionId);
	if (!target) {
		return NextResponse.json({ error: "Version not found" }, { status: 404 });
	}

	const blob = await env.BUCKET.get(target.objectKey);
	if (!blob) {
		return NextResponse.json({ error: "Version blob missing from storage" }, { status: 404 });
	}
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const liveKey = item.r2Key ?? driveObjectKey(item.ownerId, item.id);

	// Restore under the owner's current encryption policy, and scan the
	// restored content: a version saved before scanning (or before the policy)
	// must not become a way around either. Above the transform limit an
	// already-encrypted version is restored byte for byte; a plaintext one is
	// refused instead of stored against policy.
	let storedBytes: Uint8Array = bytes;
	let plainBytes: Uint8Array | null = null;
	let plainSize = hasEncryptedDriveMagic(bytes) ? Math.max(bytes.byteLength - 34, 0) : bytes.byteLength;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		if (shouldEncryptDriveForUser(encPolicy, item.ownerId)) {
			if (bytes.byteLength <= DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES + 1024) {
				plainBytes = hasEncryptedDriveMagic(bytes) ? decryptDriveBytes(bytes, env) : bytes;
				storedBytes = encryptDriveBytes(plainBytes, env);
				plainSize = plainBytes.byteLength;
			} else if (!hasEncryptedDriveMagic(bytes)) {
				return NextResponse.json({
					error: "This version is too large to encrypt while restoring and the owner's account requires Drive encryption, so the restore was refused instead of storing it unencrypted.",
				}, { status: 413 });
			}
		} else if (bytes.byteLength <= MAX_SCAN_BYTES + 1024) {
			plainBytes = hasEncryptedDriveMagic(bytes) ? decryptDriveBytes(bytes, env) : bytes;
			plainSize = plainBytes.byteLength;
		}
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}

	if (plainBytes && plainBytes.byteLength <= MAX_SCAN_BYTES) {
		const scan = await scanAndRecord(env, {
			source: "drive-rescan", sourceId: item.id, ownerId: item.ownerId,
			filename: item.name, contentType: target.contentType, bytes: plainBytes,
		}).catch(() => null);
		if (scan?.actionTaken === "block") {
			return NextResponse.json({ error: "This version was blocked by the antivirus scan and was not restored.", scan: { verdict: scan.verdict, detail: scan.detail } }, { status: 422 });
		}
	}

	await env.BUCKET.put(liveKey, storedBytes, { httpMetadata: { contentType: target.contentType } });

	const now = new Date();
	await db
		.update(driveItems)
		.set({ size: plainSize, updatedAt: now })
		.where(eq(driveItems.id, item.id));

	const restored = await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: item.id,
		bytes: storedBytes,
		contentType: target.contentType,
		createdBy: user.id,
		message: `Restored from ${target.shortHash}`,
	});

	return NextResponse.json({ ok: true, restored });
}
