import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { collectDriveDescendants, getDriveItem, getDriveRole } from "@/lib/drive/access";
import type { DriveRow } from "@/lib/drive/types";
import { readJsonBody } from "@/lib/http/request";
import { classifyDriveFile, workspaceFileUrl } from "@/lib/workspace/files";
import { getEnabledModulesMap, WORKSPACE_KIND_MODULE, type WorkspaceModuleId } from "@/lib/workspace/modules";

/**
 * File mentions (`@[file:<id>]` tokens in chat messages, comments, …).
 *
 * GET  ?q=…   picker search — only items the caller can open in Drive
 *             (own items plus shares, including shares inherited from an
 *             ancestor folder) are ever returned.
 * POST {ids}  resolve tokens for rendering — name/link are returned only
 *             when the caller currently has Drive access to that item;
 *             otherwise the entry is just `{ id, accessible: false }`, so
 *             mentioning a private file leaks neither its name nor a link.
 */

export type FileMentionDto = {
	id: string;
	accessible: boolean;
	name?: string;
	kind?: "file" | "folder";
	/** Workspace kind for Docs/Sheets/Slides files, null for plain files/folders. */
	docKind?: "doc" | "sheet" | "slide" | null;
	href?: string;
	role?: string;
};

function toDto(item: DriveRow, role: string, enabledModules: Record<WorkspaceModuleId, boolean>): FileMentionDto {
	const docKind = item.kind === "file" ? classifyDriveFile(item.name, item.contentType) : null;
	// Never link into a disabled editor module; the file is still in Drive.
	const href =
		item.kind === "folder"
			? `/drive?folder=${encodeURIComponent(item.id)}`
			: docKind && enabledModules[WORKSPACE_KIND_MODULE[docKind]]
				? workspaceFileUrl(docKind, item.id)
				: `/drive${item.parentId ? `?folder=${encodeURIComponent(item.parentId)}` : ""}`;
	return {
		id: item.id,
		accessible: true,
		name: item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet)$/i, ""),
		kind: item.kind,
		docKind,
		href,
		role,
	};
}

async function requireCaller(request: Request) {
	const env = getEnv();
	try {
		return { env, user: await requireUser(env, request) };
	} catch {
		return null;
	}
}

export async function GET(request: Request) {
	const caller = await requireCaller(request);
	if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const { env, user } = caller;
	const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
	const db = getDb(env);

	// Candidates: own items + everything under a share granted to the caller.
	// Final access is still verified per item with getDriveRole below, which
	// also drops trashed items / items under a trashed ancestor.
	const [own, shareRows] = await Promise.all([
		db
			.select()
			.from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
			.orderBy(desc(driveItems.updatedAt))
			.limit(400),
		db.select({ itemId: driveShares.itemId }).from(driveShares).where(eq(driveShares.userId, user.id)),
	]);
	const sharedIds = [...new Set(shareRows.map((row) => row.itemId))];
	const sharedRoots = sharedIds.length
		? await db.select().from(driveItems).where(and(inArray(driveItems.id, sharedIds), isNull(driveItems.trashedAt)))
		: [];
	const sharedDescendants = sharedRoots.length
		? await collectDriveDescendants(db, sharedRoots.filter((row) => row.kind === "folder").map((row) => row.id))
		: [];

	const byId = new Map<string, DriveRow>();
	for (const row of [...own, ...sharedRoots, ...sharedDescendants]) {
		if (!row.trashedAt && !row.uploadId) byId.set(row.id, row);
	}
	const candidates = [...byId.values()]
		.filter((row) => !q || row.name.toLowerCase().includes(q))
		.sort((a, b) => {
			// Prefix matches first, then most recently updated.
			const prefix = Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q));
			return prefix || b.updatedAt.getTime() - a.updatedAt.getTime();
		})
		.slice(0, 40);

	const enabledModules = await getEnabledModulesMap(env.DB);
	const files: FileMentionDto[] = [];
	for (const item of candidates) {
		if (files.length >= 8) break;
		const role = await getDriveRole(db, user.id, item);
		if (role) files.push(toDto(item, role, enabledModules));
	}
	return NextResponse.json({ files });
}

const resolveSchema = z.object({
	ids: z.array(z.string().min(1).max(128)).max(50),
});

export async function POST(request: Request) {
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const caller = await requireCaller(request);
	if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const { env, user } = caller;
	const body = await readJsonBody(request, 16 * 1024).catch(() => null);
	const parsed = resolveSchema.safeParse(body);
	if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

	const db = getDb(env);
	const enabledModules = await getEnabledModulesMap(env.DB);
	const files: FileMentionDto[] = [];
	for (const id of new Set(parsed.data.ids)) {
		const item = await getDriveItem(db, id);
		const role = item && !item.uploadId ? await getDriveRole(db, user.id, item) : null;
		files.push(item && role ? toDto(item, role, enabledModules) : { id, accessible: false });
	}
	return NextResponse.json({ files });
}
