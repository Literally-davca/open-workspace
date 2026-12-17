import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { isWopiConfigured, verifyWopiToken, WOPI_MAX_FILE_BYTES, type WopiTokenClaims } from "@/lib/drive/collabora";
import {
	decryptDriveBytes,
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { isFeatureEnabled } from "@/lib/features/ep-features";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { embedNativeFileMetadata } from "@/lib/workspace/files";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";

type Params = { params: Promise<{ id: string }> };

/**
 * Shared gate for GetFile/PutFile: feature flag, configured secret, valid token, and the
 * caller's *current* Drive role (so revoking a share or trashing kills outstanding tokens).
 */
async function authorizeWopi(env: CloudflareEnv, request: Request, id: string, write: boolean) {
	if (!isWopiConfigured(env) || !(await isFeatureEnabled("collabora", env))) {
		return { error: NextResponse.json({ error: "Collabora Online is disabled" }, { status: 503 }) } as const;
	}
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims: WopiTokenClaims | null = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id || (write && !claims.canWrite)) {
		return { error: NextResponse.json({ error: "Invalid WOPI access token" }, { status: 401 }) } as const;
	}
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	const role = item && item.kind === "file" ? await getDriveRole(db, claims.userId, item) : null;
	if (!item || item.kind !== "file" || !role || (write && !canEditDrive(role))) {
		return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) } as const;
	}
	if (await isQuarantined(env, item.id).catch(() => false)) {
		return { error: NextResponse.json({ error: "Quarantined by the antivirus scan" }, { status: 403 }) } as const;
	}
	return { db, item, claims, role, error: null } as const;
}

/** WOPI GetFile endpoint — streams decrypted document bytes from Drive bucket to Collabora Online. */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const auth = await authorizeWopi(env, request, id, false);
	if (auth.error) return auth.error;
	const { item } = auth;
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	const raw = obj ? new Uint8Array(await obj.arrayBuffer()) : new Uint8Array(0);
	const plain = decryptDriveBytes(raw, env);
	return new NextResponse(Buffer.from(plain), {
		status: 200,
		headers: {
			"Content-Type": "application/octet-stream",
			"Cache-Control": "no-store",
		},
	});
}

/** WOPI PutFile endpoint — persists saved document bytes from Collabora Online back into Drive bucket. */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const auth = await authorizeWopi(env, request, id, true);
	if (auth.error) return auth.error;
	const { db, item, claims } = auth;

	const declared = Number(request.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > WOPI_MAX_FILE_BYTES) {
		return NextResponse.json({ error: "File exceeds the WOPI size limit" }, { status: 413 });
	}
	const uploadedBytes = new Uint8Array(await request.arrayBuffer());
	if (uploadedBytes.byteLength > WOPI_MAX_FILE_BYTES) {
		return NextResponse.json({ error: "File exceeds the WOPI size limit" }, { status: 413 });
	}
	// Collabora rewrites the whole archive and drops/keeps parts as it
	// pleases; a native file's embedded metadata is (re)written here so it
	// always names this instance and item.
	const bytes = embedNativeFileMetadata(item.name, item.contentType ?? "", uploadedBytes, {
		instance: getPublicOrigin(env, request),
		fileId: item.id,
	});
	// The owner's quota absorbs the delta, same as an upload into their folder.
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, item.ownerId)) - item.size + bytes.byteLength > limit) {
		return NextResponse.json({ error: "Not enough Drive storage left for this file" }, { status: 413 });
	}

	// Same scan pattern as Drive upload: a "block" verdict keeps the previous bytes,
	// a "quarantine" verdict is recorded and enforced on the next open/download.
	const scan = await scanAndRecord(env, {
		source: "drive-upload",
		sourceId: item.id,
		ownerId: item.ownerId,
		filename: item.name,
		contentType: item.contentType ?? undefined,
		bytes,
	}).catch(() => null);
	if (scan?.actionTaken === "block") {
		return NextResponse.json({ error: "This file was blocked by the antivirus scan." }, { status: 403 });
	}

	const now = new Date();
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const encPolicy = await getDriveEncryptionPolicy(env.DB);
	const stored = shouldEncryptDriveForUser(encPolicy, item.ownerId)
		? encryptDriveBytes(bytes, env)
		: bytes;
	await env.BUCKET.put(key, stored, {
		httpMetadata: { contentType: item.contentType || "application/octet-stream" },
	});
	await db
		.update(driveItems)
		.set({ size: bytes.byteLength, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
		.where(eq(driveItems.id, item.id));
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: item.id, bytes: stored, contentType: item.contentType || "application/octet-stream",
		createdBy: claims.userId, ownerId: item.ownerId, message: "Saved in Collabora",
		coalesceWindowMs: 10 * 60_000,
	}).catch(() => null);

	return NextResponse.json({
		LastModifiedTime: now.toISOString(),
	});
}
