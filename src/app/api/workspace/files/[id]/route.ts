import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { createWopiToken, getCollaboraUrl, isWopiConfigured } from "@/lib/drive/collabora";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";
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
	align: z.enum(["left", "center"]).optional(),
	bodySize: z.enum(["s", "m", "l"]).optional(),
	layout: z.enum(["standard", "centered", "title-only"]).optional(),
	shapes: z
		.array(
			z.object({
				id: z.string().min(1).max(64),
				kind: z.enum(["rect", "ellipse", "arrow", "line"]),
				color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
				x: z.number().min(0).max(100),
				y: z.number().min(0).max(100),
				w: z.number().min(0).max(100),
				h: z.number().min(0).max(100),
			}),
		)
		.max(100)
		.optional(),
	charts: z
		.array(
			z.object({
				id: z.string().min(1).max(64),
				sourceFileId: z.string().min(1).max(128),
				chartId: z.string().min(1).max(64),
				title: z.string().max(200).optional(),
				sourceName: z.string().max(200).optional(),
			}),
		)
		.max(50)
		.optional(),
	transition: z.enum(["none", "fade", "slide", "zoom"]).optional(),
	animation: z.enum(["none", "fade", "rise", "zoom"]).optional(),
});

/** The editor loads the whole file into memory and returns it as JSON text. */
const MAX_WORKSPACE_FILE_BYTES = 32 * 1024 * 1024;

const updateFileSchema = z.object({
	name: z.string().trim().min(1).max(200).optional(),
	content: z.string().max(10 * 1024 * 1024).optional(),
	slides: z.array(slideItemSchema).min(1).max(200).optional(),
	// Optimistic locking: the drive_items.revision the editor loaded / last
	// saved. When it no longer matches, another writer saved in between and
	// the PUT is refused with 409 instead of silently overwriting their
	// work. `force` is the explicit user choice to overwrite after that
	// warning. baseUpdatedAt is the legacy token for older clients.
	baseRevision: z.number().int().min(0).optional(),
	baseUpdatedAt: z.string().datetime().optional(),
	force: z.boolean().optional(),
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
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning." }, { status: 403 });
	}
	if (item.size > MAX_WORKSPACE_FILE_BYTES) {
		return NextResponse.json({ error: "This file is too large to open in the workspace editor; download it from Drive instead." }, { status: 413 });
	}
	// Lightweight version probe for the editors' polling fallback when the
	// collab WebSocket is unavailable: no content read, just the revision.
	if (new URL(request.url).searchParams.get("meta") === "1") {
		return NextResponse.json(
			{ file: { id: item.id, name: item.name, canWrite: canEditDrive(role), role, updatedAt: item.updatedAt.toISOString(), revision: item.revision } },
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	const canWrite = canEditDrive(role);
	const fileKind = classifyDriveFile(item.name, item.contentType) ?? "doc";
	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	const obj = await env.BUCKET.get(key);
	if (obj && obj.size > MAX_WORKSPACE_FILE_BYTES + 1024) {
		return NextResponse.json({ error: "This file is too large to open in the workspace editor; download it from Drive instead." }, { status: 413 });
	}
	const storedBytes = obj ? new Uint8Array(await obj.arrayBuffer()) : null;
	let plainBytes: Uint8Array | null;
	try {
		plainBytes = storedBytes ? decryptDriveBytes(storedBytes, env) : null;
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}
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
	if (collaboraBase && isWopiConfigured(env)) {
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
				role,
				updatedAt: item.updatedAt.toISOString(),
				revision: item.revision,
				collaboraEnabled: Boolean(collaboraBase) && isWopiConfigured(env),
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
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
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
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning." }, { status: 403 });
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

	// Optimistic locking, fast path: refuse before scanning/writing when the
	// editor's base revision is already stale. The conditional claim below
	// closes the remaining race between this check and the content write.
	const currentUpdatedAt = item.updatedAt.toISOString();
	const conflict = (revision: number, updatedAt: string) =>
		NextResponse.json(
			{ error: "This file was changed by someone else since you opened it.", code: "version_conflict", updatedAt, revision },
			{ status: 409 },
		);
	if (!parsed.data.force && parsed.data.baseRevision !== undefined && parsed.data.baseRevision !== item.revision) {
		return conflict(item.revision, currentUpdatedAt);
	}
	if (!parsed.data.force && parsed.data.baseRevision === undefined && parsed.data.baseUpdatedAt && parsed.data.baseUpdatedAt !== currentUpdatedAt) {
		return conflict(item.revision, currentUpdatedAt);
	}

	let nextSize = item.size;
	const nextName = parsed.data.name ?? item.name;
	let rawBytes: Uint8Array | null = null;
	if (Array.isArray(parsed.data.slides)) {
		rawBytes = createPptxFromSlides(parsed.data.slides, nextName);
	} else if (typeof parsed.data.content === "string") {
		rawBytes = new TextEncoder().encode(parsed.data.content);
	}
	let storedBytes: Uint8Array | null = null;
	if (rawBytes) {
		// Scan the new content like an upload; a "block" verdict keeps the old
		// stored version untouched, quarantine/flag are recorded for the item.
		const scan = await scanAndRecord(env, {
			source: "drive-upload", sourceId: item.id, ownerId: item.ownerId,
			filename: nextName, contentType: item.contentType ?? undefined, bytes: rawBytes,
		}).catch(() => null);
		if (scan?.actionTaken === "block") {
			return NextResponse.json({ error: "This content was blocked by the antivirus scan.", scan: { verdict: scan.verdict, detail: scan.detail } }, { status: 422 });
		}
		try {
			const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
			storedBytes = shouldEncryptDriveForUser(encPolicy, item.ownerId) ? encryptDriveBytes(rawBytes, env) : rawBytes;
		} catch (error) {
			if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
			throw error;
		}
		nextSize = rawBytes.byteLength;
	}

	// Claim the new revision atomically: bump revision only if it still
	// equals the revision this write is based on (or the row just read, for
	// legacy callers without baseRevision). Losing the claim means a peer
	// saved first — answer 409 before touching the stored content, so the
	// peer's bytes are never overwritten by a stale editor. `force` (the
	// user's explicit overwrite choice) claims against the current row.
	const now = new Date();
	const claimCondition = parsed.data.force
		? eq(driveItems.revision, item.revision)
		: parsed.data.baseRevision !== undefined
			? eq(driveItems.revision, parsed.data.baseRevision)
			: parsed.data.baseUpdatedAt
				? eq(driveItems.updatedAt, new Date(parsed.data.baseUpdatedAt))
				: eq(driveItems.revision, item.revision);
	const claimed = await db
		.update(driveItems)
		.set({ name: nextName, size: nextSize, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
		.where(and(eq(driveItems.id, item.id), claimCondition))
		.returning({ id: driveItems.id, revision: driveItems.revision });
	if (claimed.length === 0) {
		const fresh = await getDriveItem(db, id);
		return conflict(fresh?.revision ?? item.revision, fresh?.updatedAt.toISOString() ?? currentUpdatedAt);
	}
	const nextRevision = claimed[0]!.revision;

	if (rawBytes && storedBytes) {
		const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
		try {
			await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType: item.contentType } });
		} catch (error) {
			// Roll the claim back so the file does not look saved when the
			// content write failed; the editor keeps its payload and retries
			// against the original base version.
			await db
				.update(driveItems)
				.set({ name: item.name, size: item.size, updatedAt: item.updatedAt, revision: item.revision })
				.where(and(eq(driveItems.id, item.id), eq(driveItems.revision, nextRevision)))
				.catch(() => undefined);
			throw error;
		}
		await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: item.id,
			bytes: storedBytes,
			contentType: item.contentType,
			createdBy: user.id,
			message: parsed.data.name && parsed.data.name !== item.name ? `Renamed & saved (${parsed.data.name})` : "Saved version",
			// Editor autosave: fold saves within 10 minutes into one version.
			coalesceWindowMs: 10 * 60_000,
		}).catch(() => {});
	}

	return NextResponse.json({
		ok: true,
		updatedAt: now.toISOString(),
		revision: nextRevision,
		size: nextSize,
	});
}
