import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { recordAudit } from "@/lib/audit/audit-log";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { embedNativeFileMetadata } from "@/lib/workspace/files";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getRolePermissions, resolveWorkspaceRole } from "@/lib/auth/roles";
import { getEnv } from "@/lib/cloudflare";
import { collectDriveDescendants, deleteDriveItems, getDriveItem } from "@/lib/drive/access";
import {
	decryptDriveBytes, driveEncryptionKeyProblem, encryptDriveBytes, getDriveEncryptionPolicy,
	isDriveEncryptionError, shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { contentTypeForName } from "@/lib/drive/import-utils";
import {
	canExportSharedDrive, canImportIntoSharedDrive, createSharedDrive, deleteSharedDrive, getSharedDrive,
	sharedDriveRoleFor, type SharedDrive,
} from "@/lib/drive/shared-drives";
import {
	MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES, parseSharedDriveBackup, planSharedDriveBackup,
	SHARED_DRIVE_BACKUP_MANIFEST, SharedDriveBackupError, type SharedDriveBackupManifest,
} from "@/lib/drive/shared-backup";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { driveContentDisposition, driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { buildZip, type ZipEntry } from "@/lib/drive/zip";
import { newId } from "@/lib/ids";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";

type Params = { params: Promise<{ id: string }> };

/**
 * Whole shared-drive backup.
 *  - GET  /api/drive/shared-drives/:id/backup — ZIP of the entire drive
 *    (folder structure + manifest). Any member may download it (a viewer can
 *    already read every file); the primary admin too. Non-members get 404.
 *  - POST /api/drive/shared-drives/:id/backup — restore a backup ZIP into
 *    this drive (manager or primary admin). Existing files are never
 *    overwritten; name collisions are renamed "name (2).ext".
 *  - POST /api/drive/shared-drives/new/backup — restore into a brand-new
 *    shared drive (same permission as creating one). The drive name comes
 *    from ?name=, else the backup manifest, else "Restored shared drive".
 * Both directions are capped (see shared-backup.ts) and audit-logged.
 */

/** Reads a request body up to `maxBytes`; null when it exceeds the cap. */
async function readBodyCapped(request: Request, maxBytes: number): Promise<Uint8Array | null> {
	if (!request.body) {
		const bytes = new Uint8Array(await request.arrayBuffer());
		return bytes.byteLength > maxBytes ? null : bytes;
	}
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

function backupError(error: unknown): NextResponse {
	if (error instanceof SharedDriveBackupError) {
		const status = error.code === "too_large" || error.code === "too_many_files" ? 413 : 400;
		return NextResponse.json({ error: error.message, code: error.code }, { status });
	}
	if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
	throw error;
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
	const drive = await getSharedDrive(env.DB, id);
	const isPrimaryAdmin = resolveWorkspaceRole(user) === "primary_admin";
	if (!drive || !canExportSharedDrive(drive, user.id, isPrimaryAdmin)) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}
	const db = getDb(env);
	const root = await getDriveItem(db, drive.id);
	if (!root || root.kind !== "folder") {
		return NextResponse.json({ error: "Shared drive folder not found" }, { status: 404 });
	}
	const descendants = await collectDriveDescendants(db, [drive.id]);
	let plan;
	try {
		plan = planSharedDriveBackup(drive.id, descendants);
	} catch (error) {
		return backupError(error);
	}
	const skipped = [...plan.skipped];
	const entries: ZipEntry[] = plan.folders.map((folder) => ({
		path: folder.path,
		bytes: new Uint8Array(0),
		modifiedAt: folder.row.updatedAt,
	}));
	let totalBytes = 0;
	for (const file of plan.files) {
		if (await isQuarantined(env, file.row.id)) {
			skipped.push(`${file.path} (quarantined by the antivirus scan)`);
			continue;
		}
		const object = await env.BUCKET.get(file.row.r2Key ?? driveObjectKey(file.row.ownerId, file.row.id));
		if (!object) {
			skipped.push(`${file.path} (missing from storage)`);
			continue;
		}
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
		} catch (error) {
			if (!isDriveEncryptionError(error)) throw error;
			skipped.push(`${file.path} (cannot decrypt)`);
			continue;
		}
		totalBytes += plain.byteLength;
		entries.push({ path: file.path, bytes: plain, modifiedAt: file.row.updatedAt });
	}
	const manifest: SharedDriveBackupManifest = {
		kind: "open-workspace-shared-drive-backup",
		version: 1,
		driveId: drive.id,
		driveName: drive.name,
		exportedAt: new Date().toISOString(),
		exportedBy: user.id,
		files: entries.length - plan.folders.length,
		folders: plan.folders.length,
		totalBytes,
		skipped,
	};
	entries.unshift({
		path: SHARED_DRIVE_BACKUP_MANIFEST,
		bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
	});
	if (skipped.length) {
		entries.push({
			path: "skipped-files.txt",
			bytes: new TextEncoder().encode(`These items were not included in the backup:\n\n${skipped.join("\n")}\n`),
		});
	}
	const zip = buildZip(entries);
	await recordAudit(env, {
		actorUserId: user.id,
		action: "drive.shared_backup_exported",
		metadata: { driveId: drive.id, driveName: drive.name, files: manifest.files, folders: manifest.folders, bytes: totalBytes, skipped: skipped.length, role: sharedDriveRoleFor(drive, user.id) ?? "primary_admin" },
		request,
	});
	const stamp = new Date().toISOString().slice(0, 10);
	const safeName = drive.name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "shared-drive";
	return new Response(Buffer.from(zip), {
		headers: {
			"Content-Type": "application/zip",
			"Content-Disposition": driveContentDisposition(`${safeName}-backup-${stamp}.zip`, false),
			"Content-Length": String(zip.byteLength),
			"X-Backup-Files": String(manifest.files),
			"X-Backup-Skipped": String(skipped.length),
			"Cache-Control": "private, no-store",
		},
	});
}

/** "report.pdf" taken -> "report (2).pdf", like the zip writer's dedupe. */
function dedupeName(name: string, taken: Set<string>): string {
	if (!taken.has(name.toLowerCase())) return name;
	const dot = name.lastIndexOf(".");
	for (let count = 2; ; count += 1) {
		const candidate = dot > 0 ? `${name.slice(0, dot)} (${count})${name.slice(dot)}` : `${name} (${count})`;
		if (!taken.has(candidate.toLowerCase())) return candidate;
	}
}

export async function POST(request: Request, { params }: Params) {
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
	const isPrimaryAdmin = resolveWorkspaceRole(user) === "primary_admin";

	// Resolve (or, for "new", defer creating) the target drive before reading
	// the body, so an unauthorised caller never uploads 200 MB for nothing.
	let drive: SharedDrive | null = null;
	if (id === "new") {
		if (!getRolePermissions(resolveWorkspaceRole(user)).canManageTeamShared) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
	} else {
		drive = await getSharedDrive(env.DB, id);
		if (!drive || !canImportIntoSharedDrive(drive, user.id, isPrimaryAdmin)) {
			return NextResponse.json({ error: "Not found" }, { status: 404 });
		}
	}

	const declared = Number(request.headers.get("content-length") ?? 0);
	if (declared > MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES) {
		return NextResponse.json({ error: `The backup archive is larger than the ${MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES} byte import limit.` }, { status: 413 });
	}
	// Stream with a hard cap: a missing/lying content-length must not let
	// the whole (unbounded) body buffer in memory before the size check.
	const archiveBytes = await readBodyCapped(request, MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES);
	if (!archiveBytes) {
		return NextResponse.json({ error: `The backup archive is larger than the ${MAX_SHARED_DRIVE_BACKUP_ARCHIVE_BYTES} byte import limit.` }, { status: 413 });
	}
	let backup;
	try {
		backup = parseSharedDriveBackup(archiveBytes);
	} catch (error) {
		return backupError(error);
	}
	if (!backup.files.length && !backup.folders.length) {
		return NextResponse.json({ error: "The backup archive is empty." }, { status: 400 });
	}

	const createdItemIds: string[] = [];
	try {
		if (!drive) {
			const requestedName = normalizeDriveName(new URL(request.url).searchParams.get("name"));
			const name = requestedName ?? normalizeDriveName(backup.manifest?.driveName) ?? "Restored shared drive";
			drive = await createSharedDrive(env.DB, {
				name,
				description: backup.manifest ? `Restored from a backup of ${backup.manifest.driveName} (${backup.manifest.exportedAt.slice(0, 10)})` : "Restored from a backup",
				createdBy: user.id,
			});
			await db.insert(driveItems).values({
				id: drive.id, ownerId: user.id, parentId: null, kind: "folder", name: drive.name, size: 0, contentType: "inode/directory",
			});
			await db.insert(driveShares).values({ id: newId("dsh"), itemId: drive.id, userId: user.id, role: "edit" });
		}
		const root = await getDriveItem(db, drive.id);
		if (!root || root.kind !== "folder") {
			return NextResponse.json({ error: "Shared drive folder not found" }, { status: 404 });
		}
		const ownerId = root.ownerId;

		// Quota checks before any byte is written.
		const storageLimit = await getDriveStorageLimit(env);
		if (storageLimit !== null && (await getDriveStorageUsed(db, ownerId)) + backup.totalBytes > storageLimit) {
			return NextResponse.json({ error: "Not enough Drive storage left to restore this backup" }, { status: 413 });
		}
		if (drive.quotaBytes !== null) {
			const descendants = await collectDriveDescendants(db, [drive.id]);
			const used = descendants.filter((row) => row.kind === "file" && !row.trashedAt).reduce((sum, row) => sum + row.size, 0);
			if (used + backup.totalBytes > drive.quotaBytes) {
				return NextResponse.json({ error: "Restoring this backup would exceed the shared drive quota" }, { status: 413 });
			}
		}
		let encrypt = false;
		try {
			const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
			encrypt = shouldEncryptDriveForUser(policy, ownerId);
			if (encrypt) {
				const problem = driveEncryptionKeyProblem(env);
				if (problem) return NextResponse.json({ error: problem }, { status: 503 });
			}
		} catch (error) {
			return backupError(error);
		}

		// Folder tree first; existing folders with the same name are reused,
		// existing files are never overwritten (renamed instead, see below).
		const folderIdByPath = new Map<string, string>([["", drive.id]]);
		const childrenOf = async (parentId: string) => db
			.select({ id: driveItems.id, name: driveItems.name, kind: driveItems.kind })
			.from(driveItems)
			.where(and(eq(driveItems.parentId, parentId), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)));
		let foldersCreated = 0;
		for (const folderPath of backup.folders) {
			const segments = folderPath.split("/");
			const name = normalizeDriveName(segments[segments.length - 1]);
			const parentId = folderIdByPath.get(segments.slice(0, -1).join("/"));
			if (!name || !parentId) continue;
			const existing = (await childrenOf(parentId)).find(
				(child) => child.kind === "folder" && child.name.toLowerCase() === name.toLowerCase(),
			);
			if (existing) {
				folderIdByPath.set(folderPath, existing.id);
				continue;
			}
			const folderId = newId("drv");
			await db.insert(driveItems).values({
				id: folderId, ownerId, parentId, kind: "folder", name, size: 0, contentType: "inode/directory",
			});
			createdItemIds.push(folderId);
			folderIdByPath.set(folderPath, folderId);
			foldersCreated += 1;
		}

		const takenByParent = new Map<string, Set<string>>();
		const takenNames = async (parentId: string): Promise<Set<string>> => {
			let taken = takenByParent.get(parentId);
			if (!taken) {
				taken = new Set((await childrenOf(parentId)).map((child) => child.name.toLowerCase()));
				takenByParent.set(parentId, taken);
			}
			return taken;
		};
		let filesCreated = 0;
		let renamed = 0;
		const skipped: string[] = [];
		for (const file of backup.files) {
			const segments = file.path.split("/");
			const rawName = normalizeDriveName(segments[segments.length - 1]);
			const parentId = folderIdByPath.get(segments.slice(0, -1).join("/"));
			if (!rawName || !parentId) {
				skipped.push(`${file.path} (invalid name)`);
				continue;
			}
			const itemId = newId("drv");
			const scan = await scanAndRecord(env, {
				source: "drive-upload", sourceId: itemId, ownerId, filename: rawName, bytes: file.bytes,
			}).catch(() => null);
			if (scan?.actionTaken === "block") {
				skipped.push(`${file.path} (blocked by the antivirus scan)`);
				continue;
			}
			const taken = await takenNames(parentId);
			const name = dedupeName(rawName, taken);
			if (name !== rawName) renamed += 1;
			taken.add(name.toLowerCase());
			const contentType = contentTypeForName(name, file.bytes.subarray(0, 512));
			// Restored files are new items (possibly from another instance's
			// backup): native metadata is rewritten to this instance + the
			// new item id instead of trusting the archive.
			const plainBytes = embedNativeFileMetadata(name, contentType, file.bytes, {
				instance: getPublicOrigin(env, request),
				fileId: itemId,
			});
			const stored = encrypt ? encryptDriveBytes(plainBytes, env) : plainBytes;
			const key = driveObjectKey(ownerId, itemId);
			await env.BUCKET.put(key, stored, { httpMetadata: { contentType } });
			try {
				await db.insert(driveItems).values({
					id: itemId, ownerId, parentId, kind: "file", name, r2Key: key,
					size: plainBytes.byteLength, contentType,
				});
			} catch (error) {
				await env.BUCKET.delete(key).catch(() => undefined);
				throw error;
			}
			createdItemIds.push(itemId);
			filesCreated += 1;
			// Restored files start their version history with the restored content.
			await recordDriveVersion(env.DB, env.BUCKET, {
				itemId, bytes: stored, contentType, createdBy: user.id, ownerId: null, message: "Restored from backup",
			}).catch(() => null);
		}

		await recordAudit(env, {
			actorUserId: user.id,
			action: "drive.shared_backup_imported",
			metadata: { driveId: drive.id, driveName: drive.name, files: filesCreated, folders: foldersCreated, renamed, skipped: skipped.length, bytes: backup.totalBytes, newDrive: id === "new" },
			request,
		});
		return NextResponse.json(
			{ ok: true, drive: { id: drive.id, name: drive.name }, files: filesCreated, folders: foldersCreated, renamed, skipped },
			{ status: id === "new" ? 201 : 200 },
		);
	} catch (error) {
		// A failed restore removes what it created instead of leaving a half tree.
		if (createdItemIds.length) {
			const rows: NonNullable<Awaited<ReturnType<typeof getDriveItem>>>[] = [];
			for (const itemId of createdItemIds) {
				const row = await getDriveItem(db, itemId).catch(() => null);
				if (row) rows.push(row);
			}
			if (rows.length) await deleteDriveItems(env, rows).catch(() => undefined);
		}
		if (id === "new" && drive) {
			const root = await getDriveItem(db, drive.id).catch(() => null);
			if (root) await deleteDriveItems(env, [root]).catch(() => undefined);
			await deleteSharedDrive(env.DB, drive.id).catch(() => undefined);
		}
		return backupError(error);
	}
}
