import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { canEditDrive, driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { encryptDriveBytes, getDriveEncryptionPolicy, isDriveEncryptionError, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { getRequestLocale } from "@/lib/i18n/server";
import { getPublicOrigin } from "@/lib/auth/oidc";
import {
	BUILTIN_TEMPLATES,
	localizeBuiltinTemplate,
	classifyDriveFile,
	createMinimalPptxBytes,
	createPptxFromSlides,
	embedNativeMetadata,
	parseSlideTemplateContent,
	defaultBlankContent,
	defaultFileName,
	WORKSPACE_EXTENSION,
	WORKSPACE_MIME,
	workspaceFileName,
	workspaceFileUrl,
	type WorkspaceFileKind,
} from "@/lib/workspace/files";
import { getEnabledModulesMap, isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";
import { checkModuleAccess } from "@/lib/workspace/module-access";

const createFileSchema = z.object({
	kind: z.enum(["doc", "sheet", "slide"]),
	name: z.string().trim().min(1).max(200).optional(),
	parentId: z.string().trim().min(1).nullable().optional(),
	templateId: z.string().trim().min(1).optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const searchParams = new URL(request.url).searchParams;
	const kindParam = searchParams.get("kind") as WorkspaceFileKind | null;
	const limitParam = Number(searchParams.get("limit"));
	const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 50) : 50;
	const db = getDb(env);

	const sharedRows = await db
		.select({ itemId: driveShares.itemId })
		.from(driveShares)
		.where(eq(driveShares.userId, user.id));
	const sharedIds = sharedRows.map((r) => r.itemId);

	const rows = await db
		.select()
		.from(driveItems)
		.where(
			and(
				eq(driveItems.kind, "file"),
				isNull(driveItems.trashedAt),
				isNull(driveItems.uploadId),
				sharedIds.length > 0
					? or(
							eq(driveItems.ownerId, user.id),
							inArray(driveItems.id, sharedIds),
							inArray(driveItems.parentId, sharedIds),
						)
					: eq(driveItems.ownerId, user.id),
			),
		)
		.orderBy(desc(driveItems.updatedAt))
		.limit(120);

	// Starred state lives in ep_drive_stars (see /api/drive/starred); the table is
	// created lazily there, so it may not exist yet on a fresh install.
	let starredIds = new Set<string>();
	try {
		const { results } = await env.DB
			.prepare(`SELECT item_id FROM ep_drive_stars WHERE user_id = ?`)
			.bind(user.id)
			.all<{ item_id: string }>();
		starredIds = new Set((results ?? []).map((r) => r.item_id));
	} catch {
		starredIds = new Set();
	}

	// Recent files / command palette must not offer editor links into a
	// disabled module; the file itself stays reachable through Drive.
	const enabledModules = await getEnabledModulesMap(env.DB);
	const matched = rows
		.map((item) => {
			const kind = classifyDriveFile(item.name, item.contentType);
			if (!kind) return null;
			if (!enabledModules[WORKSPACE_KIND_MODULE[kind]]) return null;
			if (kindParam && kind !== kindParam) return null;
			return {
				id: item.id,
				name: item.name,
				kind,
				contentType: item.contentType,
				size: item.size,
				parentId: item.parentId,
				starred: starredIds.has(item.id),
				url: workspaceFileUrl(kind, item.id),
				updatedAt: item.updatedAt.toISOString(),
			};
		})
		.filter((v): v is NonNullable<typeof v> => v !== null);
	const files = matched.slice(0, limit);
	// The row scan itself is capped, so report truncation honestly instead of a total.
	const hasMore = matched.length > files.length || rows.length >= 120;

	return NextResponse.json({ files, limit, hasMore }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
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
	if (!user.driveEnabled) {
		return NextResponse.json({ error: "Drive is disabled for this account" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createFileSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid file payload" }, { status: 400 });
	}
	// Creating a native file is the editor module's action, not Drive's:
	// with Docs/Sheets/Slides off this must not mint files nobody can open.
	if (!(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[parsed.data.kind]))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	if (!(await checkModuleAccess(env.DB, user, WORKSPACE_KIND_MODULE[parsed.data.kind], "write")).allowed) {
		return NextResponse.json({ error: "Module access denied" }, { status: 403 });
	}

	const db = getDb(env);
	const parentId = parsed.data.parentId ?? null;
	// Creating inside someone else's shared folder makes that owner the file owner,
	// exactly like an upload there — otherwise quota/ownership could be dodged.
	let ownerId = user.id;
	if (parentId) {
		const parent = await getDriveItem(db, parentId);
		if (!parent || parent.kind !== "folder" || parent.uploadId) {
			return NextResponse.json({ error: "Target folder not found" }, { status: 404 });
		}
		const role = await getDriveRole(db, user.id, parent);
		if (!canEditDrive(role)) {
			return NextResponse.json({ error: "Not found" }, { status: 404 });
		}
		ownerId = parent.ownerId;
	}

	const kind = parsed.data.kind;
	let content = defaultBlankContent(kind);
	let resolvedName = parsed.data.name || defaultFileName(kind);

	if (parsed.data.templateId) {
		const found = BUILTIN_TEMPLATES.find((t) => t.id === parsed.data.templateId && t.kind === kind);
		const builtin = found ? localizeBuiltinTemplate(found, await getRequestLocale()) : undefined;
		if (builtin) {
			content = builtin.content;
			if (!parsed.data.name) {
				const ext = WORKSPACE_EXTENSION[kind];
				resolvedName = `${builtin.name}${ext}`;
			}
		} else {
			let row: { name: string; content: string } | null = null;
			try {
				// Only the caller's own or explicitly shared templates may be used.
				row = await env.DB
					.prepare(
						`SELECT name, content FROM ep_workspace_templates
						 WHERE id = ? AND kind = ? AND (owner_id = ? OR is_shared = 1) LIMIT 1`,
					)
					.bind(parsed.data.templateId, kind, user.id)
					.first<{ name: string; content: string }>();
			} catch {
				row = null;
			}
			if (!row) {
				return NextResponse.json({ error: "Template not found" }, { status: 404 });
			}
			content = row.content;
			if (!parsed.data.name) {
				const ext = WORKSPACE_EXTENSION[kind];
				resolvedName = `${row.name}${ext}`;
			}
		}
	}

	resolvedName = normalizeDriveName(workspaceFileName(kind, resolvedName)) ?? defaultFileName(kind);
	const id = newId("drv");
	const key = driveObjectKey(ownerId, id);
	const contentType = WORKSPACE_MIME[kind];
	// Slide templates store a JSON deck; it becomes a native .openslides (PPTX zip) here. Empty
	// or legacy non-deck content falls back to a one-slide presentation.
	const slideDeck = kind === "slide" ? parseSlideTemplateContent(content) : null;
	const contentBytes =
		kind === "slide"
			? slideDeck
				? createPptxFromSlides(slideDeck, resolvedName.replace(/\.(openslides|pptx)$/i, ""))
				: createMinimalPptxBytes(resolvedName)
			: new TextEncoder().encode(content);
	// Embed instance + file id so a downloaded/mirrored copy opens straight
	// in this editor from the desktop app. Template content is untrusted
	// here (shared templates): embedding replaces any metadata it carried.
	const rawBytes = embedNativeMetadata(kind, contentBytes, {
		instance: getPublicOrigin(env, request),
		fileId: id,
	});
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, ownerId)) + rawBytes.byteLength > limit) {
		return NextResponse.json({ error: "Not enough Drive storage left for this file" }, { status: 413 });
	}
	let storedBytes: Uint8Array;
	try {
		const encPolicy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		storedBytes = shouldEncryptDriveForUser(encPolicy, ownerId) ? encryptDriveBytes(rawBytes, env) : rawBytes;
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType } });

	const now = new Date();
	await db.insert(driveItems).values({
		id,
		ownerId,
		parentId,
		kind: "file",
		name: resolvedName,
		r2Key: key,
		size: rawBytes.byteLength,
		contentType,
		createdAt: now,
		updatedAt: now,
	});
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: id, bytes: storedBytes, contentType, createdBy: user.id, ownerId, message: "Created",
	}).catch(() => null);

	return NextResponse.json(
		{
			file: {
				id,
				name: resolvedName,
				kind,
				parentId,
				contentType,
				url: workspaceFileUrl(kind, id),
				updatedAt: now.toISOString(),
			},
		},
		{ status: 201 },
	);
}
