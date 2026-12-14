import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { listDriveVersions, recordDriveVersion } from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";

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
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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
	const role = await getDriveRole(db, user.id, item);
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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
	await env.BUCKET.put(liveKey, bytes, { httpMetadata: { contentType: target.contentType } });

	const now = new Date();
	await db
		.update(driveItems)
		.set({ size: bytes.byteLength, updatedAt: now })
		.where(eq(driveItems.id, item.id));

	const restored = await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: item.id,
		bytes,
		contentType: target.contentType,
		createdBy: user.id,
		message: `Restored from ${target.shortHash}`,
	});

	return NextResponse.json({ ok: true, restored });
}
