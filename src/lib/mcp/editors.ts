/*
 * Shared editor-file service behind the public REST API
 * (/api/v1/documents|spreadsheets|presentations) and the MCP editor tools.
 * One implementation so both surfaces enforce identical rules:
 *  - the editor module (docs/sheets/slides) must be enabled,
 *  - reads need a Drive role on the item (owner/view/comment/edit, incl.
 *    inherited folder shares); no access answers 404 like a missing item,
 *  - creating in a shared folder makes the folder owner the file owner,
 *  - comments need the comment role or higher.
 * Scope checks (api:read/api:write, mcp:editors-*) happen in the callers.
 */

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes, encryptDriveBytes, getDriveEncryptionPolicy, shouldEncryptDriveForUser } from "@/lib/drive/encryption";
import { ensureReviewTables } from "@/lib/drive/review";
import { getDriveStorageLimit, getDriveStorageUsed } from "@/lib/drive/storage";
import { canCommentDrive, canEditDrive, driveObjectKey, normalizeDriveName } from "@/lib/drive/utils";
import { recordDriveVersion } from "@/lib/drive/versions";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";
import {
	WORKSPACE_MIME,
	classifyDriveFile,
	createMinimalPptxBytes,
	createPptxFromSlides,
	defaultBlankContent,
	defaultFileName,
	embedNativeMetadata,
	parseSlideTemplateContent,
	stripWorkspaceExtension,
	workspaceFileName,
	type WorkspaceFileKind,
} from "@/lib/workspace/files";

export type EditorKind = WorkspaceFileKind; // "doc" | "sheet" | "slide"
export type EditorActor = { id: string; name: string; email: string };

export class EditorApiError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

export const EDITOR_KIND_BY_RESOURCE: Record<string, EditorKind> = {
	documents: "doc",
	spreadsheets: "sheet",
	presentations: "slide",
};

const MAX_CONTENT_BYTES = 1024 * 1024;
const MAX_TEXT_RETURN_CHARS = 256_000;

export async function requireEditorModule(env: CloudflareEnv, kind: EditorKind): Promise<void> {
	if (!(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[kind]))) {
		throw new EditorApiError(403, `The ${WORKSPACE_KIND_MODULE[kind]} module is disabled`);
	}
}

function toDto(row: typeof driveItems.$inferSelect, role: string) {
	return {
		id: row.id,
		name: stripWorkspaceExtension(row.name),
		fileName: row.name,
		kind: classifyDriveFile(row.name, row.contentType),
		size: row.size,
		contentType: row.contentType,
		parentId: row.parentId,
		ownerId: row.ownerId,
		role,
		revision: row.revision,
		createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
		updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
	};
}

export async function listEditorFiles(
	env: CloudflareEnv,
	actor: EditorActor,
	kind: EditorKind,
	options: { limit?: number; query?: string } = {},
) {
	await requireEditorModule(env, kind);
	const db = getDb(env);
	const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50) || 50, 1), 100);
	const query = options.query?.trim().toLowerCase();
	const sharedIds = (await db.select({ itemId: driveShares.itemId }).from(driveShares).where(eq(driveShares.userId, actor.id)))
		.map((row) => row.itemId);
	const own = await db.select().from(driveItems)
		.where(and(eq(driveItems.ownerId, actor.id), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
		.orderBy(desc(driveItems.updatedAt)).limit(500);
	const shared = sharedIds.length
		? await db.select().from(driveItems)
			.where(and(inArray(driveItems.id, sharedIds.slice(0, 500)), eq(driveItems.kind, "file"), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
			.orderBy(desc(driveItems.updatedAt)).limit(500)
		: [];
	const seen = new Set<string>();
	const out: ReturnType<typeof toDto>[] = [];
	for (const row of [...own, ...shared].sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))) {
		if (seen.has(row.id)) continue;
		seen.add(row.id);
		if (classifyDriveFile(row.name, row.contentType) !== kind) continue;
		if (query && !row.name.toLowerCase().includes(query)) continue;
		const role = row.ownerId === actor.id ? "owner" : await getDriveRole(db, actor.id, row);
		if (!role) continue;
		out.push(toDto(row, role));
		if (out.length >= limit) break;
	}
	return out;
}

async function loadEditorItem(env: CloudflareEnv, actor: EditorActor, kind: EditorKind, id: string) {
	await requireEditorModule(env, kind);
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || item.uploadId || classifyDriveFile(item.name, item.contentType) !== kind) {
		throw new EditorApiError(404, "Item not found");
	}
	const role = await getDriveRole(db, actor.id, item);
	if (!role) throw new EditorApiError(404, "Item not found");
	return { db, item, role };
}

async function readItemBytes(env: CloudflareEnv, item: typeof driveItems.$inferSelect): Promise<Uint8Array> {
	const object = await env.BUCKET.get(item.r2Key ?? driveObjectKey(item.ownerId, item.id));
	if (!object) throw new EditorApiError(404, "Item content not found");
	return decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
}

/** Metadata plus, for text-native kinds (doc HTML, sheet JSON), the content. */
export async function getEditorFile(env: CloudflareEnv, actor: EditorActor, kind: EditorKind, id: string) {
	const { item, role } = await loadEditorItem(env, actor, kind, id);
	const dto = toDto(item, role);
	if (kind === "slide") return { ...dto, content: null, contentNote: "Presentations are binary; use the export endpoint." };
	const bytes = await readItemBytes(env, item);
	const text = new TextDecoder().decode(bytes);
	return { ...dto, content: text.slice(0, MAX_TEXT_RETURN_CHARS), contentTruncated: text.length > MAX_TEXT_RETURN_CHARS };
}

/** Raw native bytes for download/export (.opendocs/.opensheets/.openslides). */
export async function exportEditorFile(env: CloudflareEnv, actor: EditorActor, kind: EditorKind, id: string) {
	const { item, role } = await loadEditorItem(env, actor, kind, id);
	const bytes = await readItemBytes(env, item);
	return { bytes, fileName: item.name, contentType: item.contentType, role };
}

export async function createEditorFile(
	env: CloudflareEnv,
	actor: EditorActor,
	kind: EditorKind,
	input: { name?: string; content?: string; parentId?: string | null; origin?: string },
) {
	await requireEditorModule(env, kind);
	const db = getDb(env);
	let ownerId = actor.id;
	const parentId = input.parentId ?? null;
	if (parentId) {
		const parent = await getDriveItem(db, parentId);
		if (!parent || parent.kind !== "folder" || parent.uploadId) throw new EditorApiError(404, "Target folder not found");
		const role = await getDriveRole(db, actor.id, parent);
		if (!canEditDrive(role)) throw new EditorApiError(404, "Target folder not found");
		ownerId = parent.ownerId;
	}
	const content = input.content ?? defaultBlankContent(kind);
	if (new TextEncoder().encode(content).byteLength > MAX_CONTENT_BYTES) throw new EditorApiError(413, "Content is too large");
	if (kind === "sheet" && input.content) {
		try { JSON.parse(input.content); } catch { throw new EditorApiError(400, "Spreadsheet content must be Univer workbook JSON"); }
	}
	const resolvedName = normalizeDriveName(workspaceFileName(kind, input.name || defaultFileName(kind))) ?? defaultFileName(kind);
	const id = newId("drv");
	const key = driveObjectKey(ownerId, id);
	const contentType = WORKSPACE_MIME[kind];
	const slideDeck = kind === "slide" ? parseSlideTemplateContent(content) : null;
	if (kind === "slide" && input.content && !slideDeck) {
		throw new EditorApiError(400, "Presentation content must be a JSON slide deck (or omitted for a blank deck)");
	}
	const contentBytes = kind === "slide"
		? (slideDeck ? createPptxFromSlides(slideDeck, stripWorkspaceExtension(resolvedName)) : createMinimalPptxBytes(resolvedName))
		: new TextEncoder().encode(content);
	const rawBytes = embedNativeMetadata(kind, contentBytes, { instance: input.origin ?? "", fileId: id });
	const limit = await getDriveStorageLimit(env);
	if (limit !== null && (await getDriveStorageUsed(db, ownerId)) + rawBytes.byteLength > limit) {
		throw new EditorApiError(413, "Not enough Drive storage left for this file");
	}
	const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const storedBytes = shouldEncryptDriveForUser(policy, ownerId) ? encryptDriveBytes(rawBytes, env) : rawBytes;
	await env.BUCKET.put(key, storedBytes, { httpMetadata: { contentType } });
	const now = new Date();
	try {
		await db.insert(driveItems).values({
			id, ownerId, parentId, kind: "file", name: resolvedName, r2Key: key,
			size: rawBytes.byteLength, contentType, createdAt: now, updatedAt: now,
		});
	} catch (error) {
		await env.BUCKET.delete(key).catch(() => undefined);
		throw error;
	}
	await recordDriveVersion(env.DB, env.BUCKET, {
		itemId: id, bytes: storedBytes, contentType, createdBy: actor.id, ownerId, message: "Created via API",
	}).catch(() => undefined);
	const item = await getDriveItem(db, id);
	return toDto(item!, ownerId === actor.id ? "owner" : "edit");
}

type CommentRow = { id: string; user_id: string; author_name: string; body: string; created_at: number; parent_id: string | null; resolved_at: number | null };

export async function listEditorComments(env: CloudflareEnv, actor: EditorActor, kind: EditorKind, id: string) {
	const { item, role } = await loadEditorItem(env, actor, kind, id);
	await ensureReviewTables(env.DB);
	const { results } = await env.DB
		.prepare(`SELECT id, user_id, author_name, body, created_at, parent_id, resolved_at FROM ep_drive_comments WHERE item_id = ? ORDER BY created_at ASC, id ASC LIMIT 500`)
		.bind(item.id)
		.all<CommentRow>();
	return {
		role,
		canComment: canCommentDrive(role),
		comments: (results ?? []).map((row) => ({
			id: row.id, userId: row.user_id, authorName: row.author_name, body: row.body,
			createdAt: Number(row.created_at), parentId: row.parent_id,
			resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
		})),
	};
}

export async function addEditorComment(
	env: CloudflareEnv,
	actor: EditorActor,
	kind: EditorKind,
	id: string,
	input: { body: string; parentId?: string },
) {
	const { item, role } = await loadEditorItem(env, actor, kind, id);
	if (!canCommentDrive(role)) throw new EditorApiError(403, "Viewers cannot comment on this item");
	const body = input.body?.trim();
	if (!body || body.length > 4_000) throw new EditorApiError(400, "Comment body is required (max 4000 characters)");
	await ensureReviewTables(env.DB);
	let rootId: string | null = null;
	if (input.parentId) {
		const parent = await env.DB
			.prepare(`SELECT id, parent_id FROM ep_drive_comments WHERE id = ? AND item_id = ?`)
			.bind(input.parentId, item.id)
			.first<{ id: string; parent_id: string | null }>();
		if (!parent) throw new EditorApiError(404, "Parent comment not found");
		rootId = parent.parent_id ?? parent.id;
	}
	const commentId = newId("dcm");
	const now = Date.now();
	await env.DB
		.prepare(`INSERT INTO ep_drive_comments (id, item_id, user_id, author_name, body, created_at, parent_id, anchor, mentions) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '[]')`)
		.bind(commentId, item.id, actor.id, actor.name || actor.email, body, now, rootId)
		.run();
	return { id: commentId, userId: actor.id, authorName: actor.name || actor.email, body, createdAt: now, parentId: rootId, resolvedAt: null };
}
