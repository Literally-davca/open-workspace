import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { createWopiToken, getCollaboraUrl } from "@/lib/drive/collabora";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { recordDriveVersion } from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";
import { classifyDriveFile } from "@/lib/workspace/files";

type Params = { params: Promise<{ id: string }> };

const updateFileSchema = z.object({
	name: z.string().trim().min(1).max(200).optional(),
	content: z.string().max(10 * 1024 * 1024).optional(),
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
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const canWrite = canEditDrive(role);
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	const content = obj ? new TextDecoder().decode(decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env)) : "";

	const collaboraBase = getCollaboraUrl(env);
	let collaboraUrl: string | null = null;
	if (collaboraBase) {
		const { token } = createWopiToken(env, {
			fileId: item.id,
			filename: item.name,
			userId: user.id,
			userName: user.name || user.email,
			canWrite,
		});
		const wopiSrc = `${getPublicOrigin(env, request)}/api/wopi/files/${encodeURIComponent(item.id)}`;
		collaboraUrl = `${collaboraBase}/browser/dist/cool.html?WOPISrc=${encodeURIComponent(wopiSrc)}&access_token=${encodeURIComponent(token)}`;
	}

	return NextResponse.json(
		{
			file: {
				id: item.id,
				name: item.name,
				kind: classifyDriveFile(item.name, item.contentType) ?? "doc",
				contentType: item.contentType,
				parentId: item.parentId,
				canWrite,
				updatedAt: item.updatedAt.toISOString(),
				collaboraEnabled: Boolean(collaboraBase),
				collaboraUrl,
			},
			content,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request, { params }: Params) {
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
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 12 * 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateFileSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid update payload" }, { status: 400 });
	}

	const now = new Date();
	let nextSize = item.size;
	if (typeof parsed.data.content === "string") {
		const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
		const rawBytes = new TextEncoder().encode(parsed.data.content);
		const encPolicy = await getDriveEncryptionPolicy(env.DB);
		const storedBytes = shouldEncryptDriveForUser(encPolicy, item.ownerId) ? encryptDriveBytes(rawBytes, env) : rawBytes;
		await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType: item.contentType } });
		nextSize = rawBytes.byteLength;
		await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: item.id,
			bytes: storedBytes,
			contentType: item.contentType,
			createdBy: user.id,
			message: parsed.data.name && parsed.data.name !== item.name ? `Renamed & saved (${parsed.data.name})` : "Saved version",
		}).catch(() => {});
	}

	await db
		.update(driveItems)
		.set({
			name: parsed.data.name ?? item.name,
			size: nextSize,
			updatedAt: now,
		})
		.where(eq(driveItems.id, item.id));

	return NextResponse.json({
		ok: true,
		updatedAt: now.toISOString(),
		size: nextSize,
	});
}
