import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getDriveChain, getDriveItem, getDriveRole } from "@/lib/drive/access";
import { getSharedDriveForChain, sharedDriveRoleFor } from "@/lib/drive/shared-drives";
import { createWopiToken, getCollaboraUrl, isWopiConfigured } from "@/lib/drive/collabora";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { scanAndRecord } from "@/lib/scanning/service";
import { isQuarantined } from "@/lib/scanning/store";
import { recordDriveVersion } from "@/lib/drive/versions";
import { readJsonBody } from "@/lib/http/request";
import { classifyDriveFile, createPptxFromSlides, embedNativeFileMetadata, extractSlidesFromPptx, legacyFormatMigration, stripNativeFileMetadata, type SlideItem } from "@/lib/workspace/files";
import { migrateLegacyWorkspaceFormat, recordFormatMigrationAudit } from "@/lib/workspace/format-migration";
import { resolveShareEditorSession, type ShareEditorSession } from "@/lib/drive/share-links";
import { recordAudit } from "@/lib/audit/audit-log";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";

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

type FileActor =
	| { user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>; share: null; item: NonNullable<Awaited<ReturnType<typeof getDriveItem>>>; role: NonNullable<Awaited<ReturnType<typeof getDriveRole>>> }
	| { user: null; share: ShareEditorSession; item: ShareEditorSession["item"]; role: "view" | "comment" | "edit" };

/**
 * Who may open this file in the editor: a signed-in user with a Drive role,
 * or — for a native file shared by link — the short editor session the
 * public share page issued after its password gate and view claim. A
 * signed-in user without a role still falls through to the share session,
 * so opening someone else's edit link while logged in works. The share
 * session is re-validated against the link row on every request (revoked,
 * expired or downgraded links stop working at once); anonymous callers
 * without one get the same 401 whether the file exists or not.
 */
async function resolveFileActor(env: CloudflareEnv, request: Request, id: string): Promise<FileActor | { error: NextResponse }> {
	const db = getDb(env);
	// Session and item are independent reads; fetching them in parallel
	// takes one round-trip off every editor open / version poll. The item
	// is discarded for anonymous callers (the share session re-resolves
	// its own), so responses are unchanged.
	const [user, item] = await Promise.all([
		getCurrentUser(env, request).catch(() => null),
		getDriveItem(db, id),
	]);
	if (user) {
		if (!item || item.kind !== "file") {
			return { error: NextResponse.json({ error: "File not found" }, { status: 404 }) };
		}
		const role = await getDriveRole(db, user.id, item);
		if (role) return { user, share: null, item, role };
		// Shared-drive membership is the other grant: the root share row
		// normally mirrors it (members route / drive creation), but a
		// drive whose root folder was backfilled later, or restored from
		// a backup, can list for its members while every file inside
		// 403s here. Membership alone must open the editor, with the
		// same viewer/editor split WebDAV applies. Trashed items and
		// trashed ancestors stay closed, as getDriveRole has it.
		if (!item.trashedAt) {
			const chain = await getDriveChain(db, item).catch(() => []);
			if (chain.length && !chain.some((entry) => entry.trashedAt)) {
				const drive = await getSharedDriveForChain(env.DB, chain.map((entry) => entry.id));
				const sharedRole = drive ? sharedDriveRoleFor(drive, user.id) : null;
				if (sharedRole) {
					return { user, share: null, item, role: sharedRole === "viewer" ? "view" : "edit" };
				}
			}
		}
	}
	const share = await resolveShareEditorSession(db, request, id);
	if (share) return { user: null, share, item: share.item, role: share.permission === "edit" ? "edit" : share.permission === "suggest" ? "comment" : "view" };
	return {
		error: user
			? NextResponse.json({ error: "Forbidden", code: "forbidden" }, { status: 403 })
			: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
	};
}

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const actor = await resolveFileActor(env, request, id);
	if ("error" in actor) return actor.error;
	const { user, share, item, role } = actor;
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning.", code: "quarantined" }, { status: 403 });
	}
	if (item.size > MAX_WORKSPACE_FILE_BYTES) {
		return NextResponse.json({ error: "This file is too large to open in the workspace editor; download it from Drive instead." }, { status: 413 });
	}
	// The editor module gate applies to signed-in users too, not only to
	// share sessions: turning Docs/Sheets/Slides off closes the editor API,
	// not just the editor page (the file stays downloadable via Drive).
	// Unclassified files (Craft studio documents) have no editor module
	// here and keep working under their own module's page gate.
	const classifiedKind = classifyDriveFile(item.name, item.contentType);
	if (classifiedKind && !(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[classifiedKind]))) {
		return NextResponse.json({ error: "This module is disabled", code: "module_disabled" }, { status: 403 });
	}
	// Lightweight version probe for the editors' polling fallback when the
	// collab WebSocket is unavailable: no content read, just the revision.
	const canWrite = canEditDrive(role);
	if (new URL(request.url).searchParams.get("meta") === "1") {
		return NextResponse.json(
			{ file: { id: item.id, name: item.name, canWrite, role, publicShare: !!share, updatedAt: item.updatedAt.toISOString(), revision: item.revision } },
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	const fileKind = classifiedKind ?? "doc";
	// Opening a legacy native file (.epdoc/.epsheet/.pptx deck) in its editor
	// migrates it to the .open* format right away (rename + retype only).
	// View-only shares are left alone: a viewer must not rename someone
	// else's file, and the content stays readable either way. A share-link
	// editor session also leaves the name alone here; its first save folds
	// the migration in (see PUT), so merely opening an edit link renames
	// nothing.
	const migration = canWrite && user
		? await migrateLegacyWorkspaceFormat(env, item, user.id, request).catch(() => null)
		: null;
	const itemName = migration?.name ?? item.name;
	const itemContentType = migration?.contentType ?? item.contentType;
	const itemRevision = migration?.revision ?? item.revision;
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
	// Editors never see the embedded instance/file-id metadata; the save
	// path re-embeds it, replacing whatever the client sends back.
	const content = fileKind === "slide" || !plainBytes
		? ""
		: new TextDecoder().decode(stripNativeFileMetadata(itemName, itemContentType, plainBytes));
	const slides: SlideItem[] | undefined =
		fileKind === "slide" ? extractSlidesFromPptx(plainBytes ?? new Uint8Array(), itemName) : undefined;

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
	// No WOPI token for a share session: that token is a second, broader
	// credential for the file, and the native editor needs none.
	if (user && collaboraBase && isWopiConfigured(env)) {
		const { token } = createWopiToken(env, {
			fileId: item.id,
			filename: itemName,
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
				name: itemName,
				kind: fileKind,
				contentType: itemContentType,
				parentId: item.parentId,
				canWrite,
				role,
				// Editors use this to stay out of account-only surfaces
				// (collab socket, trash, comments) for link visitors.
				publicShare: !!share,
				sharePermission: share?.permission ?? null,
				updatedAt: item.updatedAt.toISOString(),
				revision: itemRevision,
				collaboraEnabled: !!user && Boolean(collaboraBase) && isWopiConfigured(env),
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
	const { id } = await params;
	const actor = await resolveFileActor(env, request, id);
	if ("error" in actor) return actor.error;
	const { user, share, item, role } = actor;
	// The share session is a cookie, so it gets the same origin check as a
	// session cookie (SameSite=Lax already keeps it off cross-site writes).
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const db = getDb(env);
	// View/download links resolve to role "view" and stop here; only an
	// edit link (or an editing user) may save.
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	// Same module gate as GET, for every actor (see there). Unclassified
	// files are Craft documents renamed through this route.
	const classifiedKind = classifyDriveFile(item.name, item.contentType);
	if (classifiedKind && !(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[classifiedKind]))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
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
	// A save is also an open: fold the legacy -> .open* migration into this
	// write's atomic claim instead of renaming first (which would bump the
	// revision and make the editor's baseRevision look stale).
	const migrationPlan = legacyFormatMigration(item.name, item.contentType);
	// An edit link may change content, not rename the owner's file (the
	// legacy-format extension migration below is the one exception, as on
	// every other save). The editor's title field simply does not stick.
	const requestedName = share ? item.name : parsed.data.name ?? item.name;
	const nextName = migrationPlan
		? (legacyFormatMigration(requestedName, item.contentType)?.newName ?? requestedName)
		: requestedName;
	const nextContentType = migrationPlan?.newContentType ?? item.contentType;
	let rawBytes: Uint8Array | null = null;
	if (Array.isArray(parsed.data.slides)) {
		rawBytes = createPptxFromSlides(parsed.data.slides, nextName);
	} else if (typeof parsed.data.content === "string") {
		rawBytes = new TextEncoder().encode(parsed.data.content);
	}
	if (rawBytes) {
		// The server is the source of truth for embedded metadata: whatever
		// instance/file-id the client content claims is replaced with this
		// instance and this item, so downloads and mirror copies open in
		// the right editor from the desktop app.
		rawBytes = embedNativeFileMetadata(nextName, nextContentType, rawBytes, {
			instance: getPublicOrigin(env, request),
			fileId: item.id,
		});
	}
	let storedBytes: Uint8Array | null = null;
	if (rawBytes && share) {
		// Link saves count against the owner's storage exactly like the
		// public replace-upload does.
		const storageLimit = await getDriveStorageLimit(env);
		if (storageLimit !== null && (await getDriveStorageUsed(db, item.ownerId)) - item.size + rawBytes.byteLength > storageLimit) {
			return NextResponse.json({ error: "Insufficient storage" }, { status: 507 });
		}
	}
	if (rawBytes) {
		// Scan the new content like an upload; a "block" verdict keeps the old
		// stored version untouched, quarantine/flag are recorded for the item.
		const scan = await scanAndRecord(env, {
			source: "drive-upload", sourceId: item.id, ownerId: item.ownerId,
			filename: nextName, contentType: nextContentType ?? undefined, bytes: rawBytes,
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
		.set({ name: nextName, contentType: nextContentType, size: nextSize, updatedAt: now, revision: sql`${driveItems.revision} + 1` })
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
			await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType: nextContentType } });
		} catch (error) {
			// Roll the claim back so the file does not look saved when the
			// content write failed; the editor keeps its payload and retries
			// against the original base version.
			await db
				.update(driveItems)
				.set({ name: item.name, contentType: item.contentType, size: item.size, updatedAt: item.updatedAt, revision: item.revision })
				.where(and(eq(driveItems.id, item.id), eq(driveItems.revision, nextRevision)))
				.catch(() => undefined);
			throw error;
		}
		await recordDriveVersion(env.DB, env.BUCKET, {
			itemId: item.id,
			bytes: storedBytes,
			contentType: nextContentType,
			createdBy: user?.id ?? item.ownerId,
			ownerId: item.ownerId,
			message: share ? "Edited via share link" : parsed.data.name && parsed.data.name !== item.name ? `Renamed & saved (${parsed.data.name})` : "Saved version",
			// Editor autosave: fold saves within 10 minutes into one version.
			coalesceWindowMs: 10 * 60_000,
		}).catch(() => {});
	}

	if (share && rawBytes) {
		await recordAudit(env, {
			targetUserId: item.ownerId,
			action: "share.link_edited",
			metadata: { linkId: share.link?.id ?? null, itemId: item.id, size: nextSize },
			request,
		}).catch(() => undefined);
	}
	if (migrationPlan) {
		await recordFormatMigrationAudit(env, item.id, migrationPlan, user?.id ?? item.ownerId, request).catch(() => undefined);
	}
	return NextResponse.json({
		ok: true,
		name: nextName,
		contentType: nextContentType,
		updatedAt: now.toISOString(),
		revision: nextRevision,
		size: nextSize,
	});
}
