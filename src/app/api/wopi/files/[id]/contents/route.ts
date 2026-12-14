import fs from "node:fs";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem } from "@/lib/drive/access";
import { getWopiFilePath, verifyWopiToken } from "@/lib/drive/collabora";
import {
	decryptDriveBytes,
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { driveObjectKey } from "@/lib/drive/utils";

type Params = { params: Promise<{ id: string }> };

/** WOPI GetFile endpoint — streams decrypted document bytes from Drive bucket to Collabora Online. */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id) {
		return NextResponse.json({ error: "Invalid WOPI access token" }, { status: 401 });
	}

	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (item && item.kind === "file") {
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

	const filePath = getWopiFilePath(id);
	const data = fs.existsSync(filePath) ? fs.readFileSync(filePath) : Buffer.alloc(0);
	return new NextResponse(data, {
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
	const accessToken = new URL(request.url).searchParams.get("access_token");
	const claims = verifyWopiToken(env, accessToken);
	if (!claims || claims.fileId !== id || !claims.canWrite) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const bytes = new Uint8Array(await request.arrayBuffer());
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	const now = new Date();

	if (item && item.kind === "file") {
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
			.set({ size: bytes.byteLength, updatedAt: now })
			.where(eq(driveItems.id, item.id));
	} else {
		const filePath = getWopiFilePath(id);
		fs.writeFileSync(filePath, Buffer.from(bytes));
	}

	return NextResponse.json({
		LastModifiedTime: now.toISOString(),
	});
}
