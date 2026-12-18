import { eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveChain, getDriveItem, getDriveRole } from "@/lib/drive/access";
import {
	getSharedDriveForChain, sharedDriveRoleFor, sharedDriveVersionPermissions,
} from "@/lib/drive/shared-drives";
import { canEditDrive, driveContentDisposition, driveObjectKey } from "@/lib/drive/utils";
import {
	deleteDriveVersion, DRIVE_VERSION_SNAPSHOT_MAX_BYTES, getDriveVersionSettings, listDriveVersions,
	MAX_VERSION_NAME_LENGTH, recordDriveVersion, updateDriveVersion, type DriveVersionDto,
} from "@/lib/drive/versions";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { classifyDriveFile, embedNativeFileMetadata, extractSlidesFromPptx } from "@/lib/workspace/files";
import { contentToPlainText, diffText, trimDiffContext } from "@/lib/workspace/doc-review";
import { readJsonBody } from "@/lib/http/request";
import {
	decryptDriveBytes, DRIVE_ENCRYPTION_TRANSFORM_MAX_BYTES, encryptDriveBytes,
	getDriveEncryptionPolicy, hasEncryptedDriveMagic, isDriveEncryptionError, shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { MAX_SCAN_BYTES, scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";

type Params = { params: Promise<{ id: string }> };

const restoreSchema = z.object({
	versionId: z.string().min(1).optional(),
	/** "snapshot" saves the live content as a (named) version instead of restoring. */
	action: z.enum(["restore", "snapshot"]).optional(),
	name: z.string().max(MAX_VERSION_NAME_LENGTH).optional(),
	keepForever: z.boolean().optional(),
});

const patchSchema = z.object({
	versionId: z.string().min(1),
	name: z.string().max(MAX_VERSION_NAME_LENGTH).nullable().optional(),
	keepForever: z.boolean().optional(),
});

/**
 * Shared-drive context of an item, when it lives in one. Version permissions
 * then follow the caller's drive role (viewer reads, editor restores/labels,
 * manager also deletes) on top of the plain Drive role, which the root share
 * already maps to view/edit.
 */
async function sharedVersionContext(env: CloudflareEnv, db: ReturnType<typeof getDb>, userId: string, item: NonNullable<Awaited<ReturnType<typeof getDriveItem>>>) {
	const chain = await getDriveChain(db, item);
	const drive = await getSharedDriveForChain(env.DB, chain.map((entry) => entry.id));
	if (!drive) return null;
	const driveRole = sharedDriveRoleFor(drive, userId);
	return {
		drive,
		driveRole,
		permissions: sharedDriveVersionPermissions(driveRole),
		dto: {
			id: drive.id,
			name: drive.name,
			role: driveRole,
			canDeleteVersions: driveRole === "manager" || item.ownerId === userId,
		},
	};
}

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
	const shared = await sharedVersionContext(env, db, user.id, item);
	// Shared-drive history prunes by the admin cap alone; its settings are the
	// manager's to see. Personal files keep the owner's combined settings.
	const settings = shared
		? (shared.driveRole === "manager" || role === "owner" ? await getDriveVersionSettings(env.DB, null).catch(() => null) : null)
		: role === "owner" ? await getDriveVersionSettings(env.DB, item.ownerId).catch(() => null) : null;

	// Human author names for the history list (createdBy is a user id).
	const authorIds = [...new Set(versions.map((version) => version.createdBy))];
	const authorRows = authorIds.length
		? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, authorIds))
		: [];
	const authorNames = new Map(authorRows.map((row) => [row.id, row.name || row.email]));
	const withAuthors = versions.map((version) => ({
		...version,
		createdByName: authorNames.get(version.createdBy) ?? null,
	}));

	// ?versionId=… -> readable preview of that version plus a word-level
	// diff against the previous version (or ?compare=current for the live
	// content), so history reads as "added/removed text", never raw JSON.
	const search = new URL(request.url).searchParams;
	const versionId = search.get("versionId");
	if (!versionId) {
		return NextResponse.json({ versions: withAuthors, settings, sharedDrive: shared?.dto ?? null }, { headers: { "Cache-Control": "no-store" } });
	}
	const index = versions.findIndex((version) => version.id === versionId);
	if (index === -1) return NextResponse.json({ error: "Version not found" }, { status: 404 });
	const target = versions[index]!;

	// ?versionId=…&download=1 -> that version's bytes as a file download, for
	// every file type (preview/diff below only make sense for readable text).
	if (search.get("download") === "1") {
		if (await isQuarantined(env, item.id)) {
			return NextResponse.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning." }, { status: 403 });
		}
		const blob = await env.BUCKET.get(target.objectKey);
		if (!blob) return NextResponse.json({ error: "Version blob missing from storage" }, { status: 404 });
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(new Uint8Array(await blob.arrayBuffer()), env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
			throw error;
		}
		// A downloaded old version of a native file still belongs to this
		// item on this instance, whatever metadata it was saved with.
		plain = embedNativeFileMetadata(item.name, target.contentType || item.contentType, plain, {
			instance: getPublicOrigin(env, request),
			fileId: item.id,
		});
		const dot = item.name.lastIndexOf(".");
		const downloadName = dot > 0
			? `${item.name.slice(0, dot)} (v${target.versionNumber ?? target.shortHash})${item.name.slice(dot)}`
			: `${item.name} (v${target.versionNumber ?? target.shortHash})`;
		return new Response(Buffer.from(plain), {
			headers: {
				"Content-Type": "application/octet-stream",
				"Content-Disposition": driveContentDisposition(downloadName, false),
				"Content-Length": String(plain.byteLength),
				"X-Content-Type-Options": "nosniff",
				"Content-Security-Policy": "default-src 'none'; sandbox",
				"Cache-Control": "private, no-store",
			},
		});
	}

	// compare=current | compare=<versionId> | absent (the previous version).
	const compareParam = search.get("compare");
	const compareCurrent = compareParam === "current";
	const previous = compareCurrent
		? null
		: compareParam
			? (versions.find((version) => version.id === compareParam && version.id !== target.id) ?? null)
			: (versions[index + 1] ?? null);
	if (compareParam && !compareCurrent && !previous) {
		return NextResponse.json({ error: "Version to compare with not found" }, { status: 404 });
	}

	const readText = async (version: DriveVersionDto): Promise<string | null> => {
		if (version.size > MAX_PREVIEW_BYTES) return null;
		const blob = await env.BUCKET.get(version.objectKey);
		if (!blob) return null;
		const stored = new Uint8Array(await blob.arrayBuffer());
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(stored, env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return null;
			throw error;
		}
		return bytesToPlainText(plain, item.name, version.contentType || item.contentType);
	};

	const text = await readText(target);
	let comparedText: string | null = null;
	let comparedTo: { id: string; createdAt: number } | "current" | null = null;
	if (compareCurrent) {
		comparedTo = "current";
		const liveKey = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
		const live = await env.BUCKET.get(liveKey);
		if (live && live.size <= MAX_PREVIEW_BYTES) {
			try {
				comparedText = bytesToPlainText(decryptDriveBytes(new Uint8Array(await live.arrayBuffer()), env), item.name, item.contentType);
			} catch {
				comparedText = null;
			}
		}
	} else if (previous) {
		comparedTo = { id: previous.id, createdAt: previous.createdAt };
		comparedText = await readText(previous);
	}

	const readable = text !== null;
	const diff = readable
		? diffText(comparedText ?? "", text)
		: { segments: [], addedWords: 0, removedWords: 0, changed: false, approximate: false };
	const previewText = text ?? "";
	return NextResponse.json(
		{
			versions: withAuthors,
			settings,
			sharedDrive: shared?.dto ?? null,
			preview: {
				version: withAuthors[index],
				readable,
				text: previewText.slice(0, MAX_PREVIEW_TEXT_CHARS),
				truncated: previewText.length > MAX_PREVIEW_TEXT_CHARS,
				comparedTo,
				comparedReadable: comparedText !== null || comparedTo === null,
				diff: {
					segments: trimDiffContext(diff.segments).map((segment) => ({
						...segment,
						text: segment.text.slice(0, MAX_PREVIEW_TEXT_CHARS),
					})),
					addedWords: diff.addedWords,
					removedWords: diff.removedWords,
					changed: diff.changed,
					approximate: diff.approximate,
				},
			},
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_TEXT_CHARS = 120_000;

/** Stored bytes -> readable text for Docs/Sheets/Slides; null for binary/unknown. */
function bytesToPlainText(bytes: Uint8Array, name: string, contentType: string): string | null {
	const kind = classifyDriveFile(name, contentType);
	if (kind === "slide") {
		const slides = extractSlidesFromPptx(bytes, name.replace(/\.pptx$/i, ""));
		return slides
			.map((slide, index) => [`${index + 1}. ${slide.title}`, slide.body, slide.notes].filter((part) => part?.trim()).join("\n"))
			.join("\n\n")
			.trim();
	}
	if (bytes.includes(0)) return null;
	let decoded: string;
	try {
		decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
	return contentToPlainText(decoded, kind);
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
	if (!parsed.success || (parsed.data.action !== "snapshot" && !parsed.data.versionId)) {
		return NextResponse.json({ error: "versionId is required" }, { status: 400 });
	}

	// Snapshot: save the live content as a version now, optionally named.
	// Works for every file type, including ones no editor ever opens.
	if (parsed.data.action === "snapshot") {
		const liveKey = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
		const live = await env.BUCKET.get(liveKey);
		if (!live) return NextResponse.json({ error: "File content missing from storage" }, { status: 404 });
		// Snapshots buffer the whole object; refuse oversized files instead
		// of risking the worker's memory (same cap as automatic snapshots).
		if (live.size > DRIVE_VERSION_SNAPSHOT_MAX_BYTES) {
			return NextResponse.json({ error: "This file is too large for a manual version snapshot." }, { status: 413 });
		}
		const stored = new Uint8Array(await live.arrayBuffer());
		const version = await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: item.id,
			bytes: stored,
			contentType: item.contentType,
			createdBy: user.id,
			ownerId: item.ownerId,
			message: parsed.data.name?.trim() ? "Named version" : "Manual snapshot",
			name: parsed.data.name ?? null,
			keepForever: parsed.data.keepForever,
		});
		return NextResponse.json({ ok: true, version }, { status: 201 });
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
		const mustEncrypt = shouldEncryptDriveForUser(encPolicy, item.ownerId);
		if (mustEncrypt) {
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
		if (plainBytes) {
			// A version saved before metadata embedding (or uploaded from
			// another instance) must not resurrect foreign metadata.
			const embedded = embedNativeFileMetadata(item.name, target.contentType || item.contentType, plainBytes, {
				instance: getPublicOrigin(env, request),
				fileId: item.id,
			});
			if (embedded !== plainBytes) {
				plainBytes = embedded;
				plainSize = embedded.byteLength;
				storedBytes = mustEncrypt || hasEncryptedDriveMagic(bytes)
					? encryptDriveBytes(embedded, env)
					: embedded;
			}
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
		.set({ size: plainSize, contentType: target.contentType, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
		.where(eq(driveItems.id, item.id));

	const restored = await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: item.id,
		bytes: storedBytes,
		contentType: target.contentType,
		createdBy: user.id,
		ownerId: item.ownerId,
		message: `Restored from ${target.shortHash}`,
	});

	return NextResponse.json({ ok: true, restored });
}

/** Shared guard for version mutations: signed in, same origin, can edit, not quarantined. */
async function authorizeVersionMutation(request: Request, params: Params["params"]) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return { error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) } as const;
	}
	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	const role = item?.kind === "file" ? await getDriveRole(db, user.id, item) : null;
	if (!item || item.kind !== "file" || !canEditDrive(role)) {
		return { error: NextResponse.json({ error: "File not found" }, { status: 404 }) } as const;
	}
	return { env, user, item, role: role!, error: null } as const;
}

/** Rename a version and/or toggle keep-forever. */
export async function PATCH(request: Request, { params }: Params) {
	const ctx = await authorizeVersionMutation(request, params);
	if (ctx.error) return ctx.error;
	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = patchSchema.safeParse(rawBody);
	if (!parsed.success || (parsed.data.name === undefined && parsed.data.keepForever === undefined)) {
		return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
	}
	const version = await updateDriveVersion(ctx.env.DB, ctx.item.id, parsed.data.versionId, {
		name: parsed.data.name,
		keepForever: parsed.data.keepForever,
	});
	if (!version) return NextResponse.json({ error: "Version not found" }, { status: 404 });
	return NextResponse.json({ ok: true, version });
}

/** Delete one version. Owner-only on personal Drive; on a shared drive the drive manager may too, editors may not. */
export async function DELETE(request: Request, { params }: Params) {
	const ctx = await authorizeVersionMutation(request, params);
	if (ctx.error) return ctx.error;
	if (ctx.role !== "owner") {
		const shared = await sharedVersionContext(ctx.env, getDb(ctx.env), ctx.user.id, ctx.item);
		if (!shared?.permissions.canDelete) {
			return NextResponse.json({ error: "Only the owner or the shared drive manager can delete versions" }, { status: 403 });
		}
	}
	const versionId = new URL(request.url).searchParams.get("versionId")?.trim();
	if (!versionId) return NextResponse.json({ error: "versionId is required" }, { status: 400 });
	const deleted = await deleteDriveVersion(ctx.env.DB, ctx.env.BUCKET, ctx.item.id, versionId);
	if (!deleted) return NextResponse.json({ error: "Version not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
