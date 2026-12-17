import type { ToolEntry } from "@mailflare/plugin-sdk";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { driveItems, driveShares } from "@mailflare/plugin-sdk/host/db/schema";
import { containsLike } from "@mailflare/plugin-sdk/host/db/sql";
import { driveListColumns, getDriveChain, getDriveItem, getDriveRole, getDriveRoles, toDriveItemDtos, withoutTrashedAncestors } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { canEditDrive, normalizeDriveName, toDriveCrumbs } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import type { ToolRunContext } from "@mailflare/plugin-sdk/host/lib/tools/types";

/*
 * What Drive gives the Assistant and MCP, through the shared tool registry. Every call runs as the signed-in
 * user (or the MCP key's user) with the same role checks as the Drive API: owner, or a share on the item or an
 * ancestor. Trashing from the chat only proposes it; the user approves in the panel. Permanent deletion is not
 * offered here at all — that stays in the Drive trash UI.
 */

const id = z.string().min(1).max(160);
const READ = "mcp:drive-read";
const WRITE = "mcp:drive-write";
const available = (user: { driveEnabled?: boolean }) => user.driveEnabled !== false;

function requireDrive(context: ToolRunContext) {
	if (!context.user.driveEnabled) throw new Error("Drive is disabled for this account");
	return getDb(context.env);
}

async function editableItem(context: ToolRunContext, itemId: string, allowTrashed = false) {
	const db = requireDrive(context);
	const item = await getDriveItem(db, itemId);
	const role = item ? await getDriveRole(db, context.user.id, item, allowTrashed) : null;
	if (!item || !canEditDrive(role)) throw new Error("Drive item not found or not editable");
	return { db, item, role: role! };
}

/** The root of a share is the owner's to rename/trash (same rule as the Drive API). */
async function requireNotShareRoot(db: ReturnType<typeof getDb>, itemId: string, role: string) {
	if (role === "owner") return;
	const [share] = await db.select({ id: driveShares.id }).from(driveShares).where(eq(driveShares.itemId, itemId)).limit(1);
	if (share) throw new Error("Only the owner can rename or trash a shared item");
}

export const driveTools: ToolEntry[] = [
	{
		name: "list_drive_items",
		description: "List Drive items: the user's root (or a folder by parentId), shared with them (view: shared) or recent files (view: recent).",
		inputSchema: z.object({ parentId: id.optional(), view: z.enum(["my", "shared", "recent"]).default("my"), limit: z.number().int().min(1).max(100).default(50) }),
		available,
		mcp: { scope: READ, readOnly: true, untrusted: true },
		run: async (context: ToolRunContext, input: { parentId?: string; view?: string; limit?: number }) => {
			const db = requireDrive(context);
			const limit = input.limit ?? 50;
			if (input.parentId) {
				const folder = await getDriveItem(db, input.parentId);
				const role = folder?.kind === "folder" ? await getDriveRole(db, context.user.id, folder) : null;
				if (!folder || !role) throw new Error("Folder not found");
				const rows = await db.select(driveListColumns).from(driveItems).where(and(eq(driveItems.parentId, folder.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId))).orderBy(desc(driveItems.updatedAt)).limit(limit);
				return { items: await toDriveItemDtos(db, rows, context.user.id, () => role), path: toDriveCrumbs(await getDriveChain(db, folder)) };
			}
			if (input.view === "shared") {
				const rows = await db.select({ item: driveListColumns, role: driveShares.role }).from(driveShares)
					.innerJoin(driveItems, eq(driveShares.itemId, driveItems.id))
					.where(and(eq(driveShares.userId, context.user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId)))
					.orderBy(desc(driveShares.createdAt)).limit(limit);
				const roles = new Map(rows.map((row) => [row.item.id, row.role]));
				const visible = await withoutTrashedAncestors(db, rows.map((row) => row.item));
				return { items: await toDriveItemDtos(db, visible, context.user.id, (row) => roles.get(row.id) ?? "view") };
			}
			const rows = await db.select(driveListColumns).from(driveItems)
				.where(and(eq(driveItems.ownerId, context.user.id), isNull(driveItems.trashedAt), isNull(driveItems.uploadId),
					input.view === "recent" ? eq(driveItems.kind, "file") : isNull(driveItems.parentId)))
				.orderBy(desc(driveItems.updatedAt)).limit(limit);
			return { items: await toDriveItemDtos(db, await withoutTrashedAncestors(db, rows), context.user.id) };
		},
	},
	{
		name: "search_drive",
		description: "Search Drive file and folder names the user owns or that are shared with them.",
		inputSchema: z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(100).default(50) }),
		available,
		mcp: { scope: READ, readOnly: true, untrusted: true },
		run: async (context: ToolRunContext, input: { query: string; limit?: number }) => {
			const db = requireDrive(context);
			// Only the newest 100 direct shares join the search (as before); fetching every share id first was unbounded.
			const sharedIds = (await db.select({ itemId: driveShares.itemId }).from(driveShares).where(eq(driveShares.userId, context.user.id)).orderBy(desc(driveShares.createdAt)).limit(100)).map((row) => row.itemId);
			const rows = await db.select(driveListColumns).from(driveItems)
				.where(and(isNull(driveItems.trashedAt), isNull(driveItems.uploadId), containsLike(driveItems.name, input.query),
					or(eq(driveItems.ownerId, context.user.id), ...(sharedIds.length ? [or(...sharedIds.slice(0, 100).map((itemId) => eq(driveItems.id, itemId)))!] : []))))
				.orderBy(desc(driveItems.updatedAt)).limit(input.limit ?? 50);
			const visible = await withoutTrashedAncestors(db, rows);
			// A name match inside a shared folder is not itself shared; keep only what the user may actually open.
			const roles = await getDriveRoles(db, context.user.id, visible);
			const allowed = visible.filter((row) => roles.has(row.id));
			return { items: await toDriveItemDtos(db, allowed, context.user.id) };
		},
	},
	{
		name: "create_drive_folder",
		description: "Create a Drive folder, in the root or inside a folder the user can edit.",
		inputSchema: z.object({ name: z.string().trim().min(1).max(255), parentId: id.optional() }),
		available,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { name: string; parentId?: string }) => {
			const db = requireDrive(context);
			const name = normalizeDriveName(input.name);
			if (!name) throw new Error("Enter a name");
			let ownerId = context.user.id;
			if (input.parentId) {
				const parent = await editableItem(context, input.parentId);
				if (parent.item.kind !== "folder") throw new Error("Parent is not a folder");
				ownerId = parent.item.ownerId;
			}
			const folderId = newId("drv");
			await db.insert(driveItems).values({ id: folderId, ownerId, parentId: input.parentId ?? null, kind: "folder", name });
			const [item] = await toDriveItemDtos(db, [(await getDriveItem(db, folderId))!], context.user.id);
			return { item };
		},
	},
	{
		name: "rename_drive_item",
		description: "Rename a Drive file or folder the user can edit.",
		inputSchema: z.object({ itemId: id, name: z.string().trim().min(1).max(255) }),
		available,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { itemId: string; name: string }) => {
			const { db, item, role } = await editableItem(context, input.itemId);
			await requireNotShareRoot(db, item.id, role);
			const name = normalizeDriveName(input.name);
			if (!name) throw new Error("Enter a name");
			await db.update(driveItems).set({ name, updatedAt: new Date() }).where(eq(driveItems.id, item.id));
			const [updated] = await toDriveItemDtos(db, [{ ...item, name }], context.user.id, () => role);
			return { item: updated };
		},
	},
	{
		name: "move_drive_item",
		description: "Move a Drive item the user owns into another of their folders, or to the root (parentId null).",
		inputSchema: z.object({ itemId: id, parentId: id.nullable() }),
		available,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { itemId: string; parentId: string | null }) => {
			const { db, item } = await editableItem(context, input.itemId);
			if (item.ownerId !== context.user.id) throw new Error("Only the owner can move this item");
			if (input.parentId) {
				if (input.parentId === item.id) throw new Error("An item cannot be moved into itself");
				const destination = await getDriveItem(db, input.parentId);
				if (!destination || destination.kind !== "folder" || destination.ownerId !== context.user.id || destination.trashedAt) throw new Error("Destination folder not found");
				// Refuse moving a folder into its own subtree.
				if ((await getDriveChain(db, destination)).some((entry) => entry.id === item.id)) throw new Error("A folder cannot be moved into itself");
			}
			await db.update(driveItems).set({ parentId: input.parentId, updatedAt: new Date() }).where(eq(driveItems.id, item.id));
			const [updated] = await toDriveItemDtos(db, [{ ...item, parentId: input.parentId }], context.user.id);
			return { item: updated };
		},
	},
	{
		name: "trash_drive_item",
		description: "Move a Drive item to the trash (restorable there). In chat this only proposes it; the user must approve.",
		inputSchema: z.object({ itemId: id }),
		available,
		confirmInChat: true,
		mcp: { scope: WRITE, destructive: true },
		run: async (context: ToolRunContext, input: { itemId: string }) => {
			const { db, item, role } = await editableItem(context, input.itemId);
			await requireNotShareRoot(db, item.id, role);
			if (context.origin === "chat") return { action: "trash_drive_item", status: "pending_approval", input, changes: { name: item.name, kind: item.kind } };
			await db.update(driveItems).set({ trashedAt: new Date(), updatedAt: new Date() }).where(eq(driveItems.id, item.id));
			return { itemId: item.id, status: "trashed" };
		},
	},
	{
		name: "restore_drive_item",
		description: "Restore the user's own Drive item from the trash.",
		inputSchema: z.object({ itemId: id }),
		available,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { itemId: string }) => {
			const { db, item, role } = await editableItem(context, input.itemId, true);
			if (role !== "owner") throw new Error("Only the owner can restore this item");
			await db.update(driveItems).set({ trashedAt: null, updatedAt: new Date() }).where(eq(driveItems.id, item.id));
			return { itemId: item.id, status: "restored" };
		},
	},
];
