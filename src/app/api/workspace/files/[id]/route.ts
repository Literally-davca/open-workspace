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
import { classifyDriveFile, createPptxFromSlides, extractSlidesFromPptx, type SlideItem } from "@/lib/workspace/files";

type Params = { params: Promise<{ id: string }> };

const slideItemSchema = z.object({
	id: z.string().min(1).max(64),
	title: z.string().max(500),
	body: z.string().max(20_000),
	notes: z.string().max(10_000),
	bg: z.enum(["dark", "light", "blue", "emerald", "amber", "violet"]),
	imageUrl: z.string().max(2_000_000).optional(),
});

const updateFileSchema = z.object({
	name: z.string().trim().min(1).max(200).optional(),
	content: z.string().max(10 * 1024 * 1024).optional(),
	slides: z.array(slideItemSchema).min(1).max(200).optional(),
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
	const fileKind = classifyDriveFile(item.name, item.contentType) ?? "doc";
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	const plainBytes = obj ? decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env) : null;
	const content = fileKind === "slide" ? "" : plainBytes ? new TextDecoder().decode(plainBytes) : "";
	const slides: SlideItem[] | undefined =
		fileKind === "slide" ? extractSlidesFromPptx(plainBytes ?? new Uint8Array(), item.name) : undefined;

	const collaboraBase = getCollaboraUrl(env);
	const rawPublicCollabora = (
		((env as unknown as Record<string, unknown>)?.COLLABORA_PUBLIC_URL as string | undefined) ??
		process.env.COLLABORA_PUBLIC_URL ??
		""
	).trim().replace(/\/+$/, "");
	const publicOrigin = getPublicOrigin(env, request);
	// Never hand internal Docker hostnames (e.g. http://open-workspace-collabora:9980) to the user's browser;
	// fall back to same-origin proxy on publicOrigin (/browser/*, /cool/*).
	const browserCollaboraBase =
		rawPublicCollabora && !rawPublicCollabora.includes("open-workspace-collabora")
			? rawPublicCollabora
			: publicOrigin;
	let collaboraUrl: string | null = null;
	if (collaboraBase) {
		const { token } = createWopiToken(env, {
			fileId: item.id,
			filename: item.name,
			userId: user.id,
			userName: user.name || user.email,
			canWrite,
		});
		const wopiSrc = `${publicOrigin}/api/wopi/files/${encodeURIComponent(item.id)}`;
		collaboraUrl = `${browserCollaboraBase}/browser/dist/cool.html?WOPISrc=${encodeURIComponent(wopiSrc)}&access_token=${encodeURIComponent(token)}`;
	}

	return NextResponse.json(
		{
			file: {
				id: item.id,
				name: item.name,
				kind: fileKind,
				contentType: item.contentType,
				parentId: item.parentId,
				canWrite,
				updatedAt: item.updatedAt.toISOString(),
				collaboraEnabled: Boolean(collaboraBase),
				collaboraUrl,
			},
			content,
			...(slides ? { slides } : {}),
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
	const nextName = parsed.data.name ?? item.name;
	let rawBytes: Uint8Array | null = null;
	if (Array.isArray(parsed.data.slides)) {
		rawBytes = createPptxFromSlides(parsed.data.slides, nextName);
	} else if (typeof parsed.data.content === "string") {
		rawBytes = new TextEncoder().encode(parsed.data.content);
	}
	if (rawBytes) {
		const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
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
			name: nextName,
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
