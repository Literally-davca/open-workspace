import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive, driveObjectKey } from "@/lib/drive/utils";
import { encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { getRequestLocale } from "@/lib/i18n/server";
import {
	BUILTIN_TEMPLATES,
	localizeBuiltinTemplate,
	classifyDriveFile,
	createMinimalPptxBytes,
	defaultBlankContent,
	defaultFileName,
	WORKSPACE_MIME,
	workspaceFileUrl,
	type WorkspaceFileKind,
} from "@/lib/workspace/files";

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

	const matched = rows
		.map((item) => {
			const kind = classifyDriveFile(item.name, item.contentType);
			if (!kind) return null;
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

	const db = getDb(env);
	const parentId = parsed.data.parentId ?? null;
	if (parentId) {
		const parent = await getDriveItem(db, parentId);
		if (!parent || parent.kind !== "folder") {
			return NextResponse.json({ error: "Target folder not found" }, { status: 404 });
		}
		const role = await getDriveRole(db, user.id, parent);
		if (!canEditDrive(role)) {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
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
				const ext = kind === "doc" ? ".epdoc" : kind === "sheet" ? ".epsheet" : ".pptx";
				resolvedName = `${builtin.name}${ext}`;
			}
		} else {
			try {
				const row = await env.DB
					.prepare(`SELECT name, content FROM ep_workspace_templates WHERE id = ? AND kind = ? LIMIT 1`)
					.bind(parsed.data.templateId, kind)
					.first<{ name: string; content: string }>();
				if (row) {
					content = row.content;
					if (!parsed.data.name) {
						const ext = kind === "doc" ? ".epdoc" : kind === "sheet" ? ".epsheet" : ".pptx";
						resolvedName = `${row.name}${ext}`;
					}
				}
			} catch {
				// Template table may not exist yet; fall back to blank content.
			}
		}
	}

	const id = newId("drv");
	const key = driveObjectKey(user.id, id);
	const contentType = WORKSPACE_MIME[kind];
	const rawBytes =
		kind === "slide" && !content
			? createMinimalPptxBytes(resolvedName)
			: new TextEncoder().encode(content);
	const encPolicy = await getDriveEncryptionPolicy(env.DB);
	const storedBytes = shouldEncryptDriveForUser(encPolicy, user.id) ? encryptDriveBytes(rawBytes, env) : rawBytes;
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType } });

	const now = new Date();
	await db.insert(driveItems).values({
		id,
		ownerId: user.id,
		parentId,
		kind: "file",
		name: resolvedName,
		r2Key: key,
		size: rawBytes.byteLength,
		contentType,
		createdAt: now,
		updatedAt: now,
	});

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
