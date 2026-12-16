import { eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { listDriveVersions, recordDriveVersion, type DriveVersionDto } from "@/lib/drive/versions";
import { classifyDriveFile, extractSlidesFromPptx } from "@/lib/workspace/files";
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
		return NextResponse.json({ versions: withAuthors }, { headers: { "Cache-Control": "no-store" } });
	}
	const index = versions.findIndex((version) => version.id === versionId);
	if (index === -1) return NextResponse.json({ error: "Version not found" }, { status: 404 });
	const target = versions[index]!;
	const compareCurrent = search.get("compare") === "current";
	const previous = compareCurrent ? null : (versions[index + 1] ?? null);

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
		.set({ size: plainSize, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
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
