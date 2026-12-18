import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, driveShares, users } from "@mailflare/plugin-sdk/host/db/schema";
import { newId } from "@mailflare/plugin-sdk/host/lib/ids";
import { authorizeDrive } from "../../../../system/lib/drive/auth";
import { loadDriveFileBytes } from "../../../../system/lib/drive/content";
import {
	collectDriveDescendants, deleteDriveItems, getDriveChain, getDriveItem, getDriveRole,
} from "@mailflare/plugin-sdk/host/lib/drive/access";
import { canEditDrive, driveContentDisposition } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { planBulkRename, validateBulkRenameSpec } from "@mailflare/plugin-sdk/host/lib/drive/bulk-rename";
import { ownsDriveLabel, setDriveLabelOnItem } from "@mailflare/plugin-sdk/host/lib/drive/labels";
import { buildZip, type ZipEntry } from "@mailflare/plugin-sdk/host/lib/drive/zip";
import { isDriveEncryptionError } from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import { isQuarantined } from "@mailflare/plugin-sdk/host/lib/scanning/store";
import type { DriveRow } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";
import { embedNativeFileMetadata, nativeMetadataInstance } from "@mailflare/plugin-sdk/host/lib/workspace/files";

const MAX_BULK_ITEMS = 200;
const MAX_ZIP_FILES = 500;
const MAX_ZIP_TOTAL_BYTES = 200 * 1024 * 1024;

type BulkResult = { id: string; ok: boolean; changed?: boolean; name?: string; error?: string };
type BulkAction = "trash" | "restore" | "delete" | "move" | "rename" | "share" | "star" | "unstar" | "label" | "unlabel" | "zip";
const ACTIONS: BulkAction[] = ["trash", "restore", "delete", "move", "rename", "share", "star", "unstar", "label", "unlabel", "zip"];

/**
 * Applies one action to several items and reports the outcome per item, so a
 * selection mixing own and shared items partially succeeds instead of failing
 * as a whole. Permissions mirror the single-item routes:
 *  - trash/rename: editors too, but not the root of someone else's share
 *  - restore/delete/move/share: owner only
 *  - star/label/zip: anyone who can open the item
 * Zip answers with the archive itself; skipped items are listed inside it.
 */
async function postHandler(request: Request) {
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const body = await request.json().catch(() => ({})) as {
		action?: unknown; ids?: unknown; parentId?: unknown; rename?: unknown;
		email?: unknown; role?: unknown; labelId?: unknown;
	};
	const action = ACTIONS.includes(body.action as BulkAction) ? (body.action as BulkAction) : null;
	if (!action) return NextResponse.json({ error: "Unknown action" }, { status: 400 });
	const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((id): id is string => typeof id === "string"))] : [];
	if (!ids.length || ids.length > MAX_BULK_ITEMS) return NextResponse.json({ error: "Select between 1 and 200 items" }, { status: 400 });

	const rows: DriveRow[] = [];
	for (let index = 0; index < ids.length; index += 50) {
		rows.push(...await db.select().from(driveItems).where(inArray(driveItems.id, ids.slice(index, index + 50))));
	}
	const byId = new Map(rows.map((row) => [row.id, row]));
	const ordered = ids.map((id) => byId.get(id) ?? null);
	const results = new Map<string, BulkResult>();
	const fail = (id: string, error: string) => results.set(id, { id, ok: false, error });
	const succeed = (id: string, changed = true, name?: string) => results.set(id, { id, ok: true, changed, ...(name ? { name } : {}) });
	const respond = () => {
		const list = ids.map((id) => results.get(id) ?? { id, ok: false, error: "not_found" });
		return NextResponse.json({
			count: list.filter((result) => result.ok && result.changed !== false).length,
			failed: list.filter((result) => !result.ok).length,
			results: list,
		});
	};

	// Roles are resolved per item; trashed items only resolve for their owner
	// when the action is about the trash itself.
	const allowTrashed = action === "restore" || action === "delete" || action === "move";
	const roles = new Map<string, Awaited<ReturnType<typeof getDriveRole>>>();
	for (const row of ordered) {
		if (row) roles.set(row.id, await getDriveRole(db, user.id, row, allowTrashed));
	}
	const shareRoots = new Set<string>();
	if (action === "trash" || action === "rename") {
		const foreign = ordered.filter((row) => row && row.ownerId !== user.id).map((row) => row!.id);
		for (let index = 0; index < foreign.length; index += 50) {
			const shares = await db.select({ itemId: driveShares.itemId }).from(driveShares).where(inArray(driveShares.itemId, foreign.slice(index, index + 50)));
			for (const share of shares) shareRoots.add(share.itemId);
		}
	}
	/** Returns true when the item may proceed; records the failure otherwise. */
	const permitted = (row: DriveRow | null, id: string): row is DriveRow => {
		if (!row || row.uploadId) {
			fail(id, "not_found");
			return false;
		}
		const role = roles.get(row.id) ?? null;
		if (!role) {
			fail(id, "not_found");
			return false;
		}
		if ((action === "trash" || action === "rename") && (!canEditDrive(role) || shareRoots.has(row.id))) {
			fail(id, "forbidden");
			return false;
		}
		if ((action === "restore" || action === "delete" || action === "move" || action === "share") && role !== "owner") {
			fail(id, "forbidden");
			return false;
		}
		return true;
	};
	const update = async (targets: DriveRow[], set: Partial<typeof driveItems.$inferInsert>) => {
		for (let index = 0; index < targets.length; index += 50) {
			await db.update(driveItems).set({ ...set, updatedAt: new Date() })
				.where(inArray(driveItems.id, targets.slice(index, index + 50).map((row) => row.id)));
		}
	};

	if (action === "trash" || action === "restore") {
		const targets: DriveRow[] = [];
		ordered.forEach((row, index) => {
			if (!permitted(row, ids[index]!)) return;
			const changed = action === "trash" ? !row.trashedAt : !!row.trashedAt;
			succeed(row.id, changed);
			if (changed) targets.push(row);
		});
		if (targets.length) await update(targets, { trashedAt: action === "trash" ? new Date() : null });
		if (action === "trash" && targets.length) await recordAudit(env, { actorUserId: user.id, action: "drive.items_trashed", metadata: { count: targets.length }, request });
		return respond();
	}

	if (action === "delete") {
		const targets: DriveRow[] = [];
		ordered.forEach((row, index) => {
			if (!permitted(row, ids[index]!)) return;
			if (!row.trashedAt) {
				fail(row.id, "not_trashed");
				return;
			}
			succeed(row.id);
			targets.push(row);
		});
		if (targets.length) await deleteDriveItems(env, targets);
		if (targets.length) await recordAudit(env, { actorUserId: user.id, action: "drive.items_deleted", metadata: { count: targets.length }, request });
		return respond();
	}

	if (action === "move") {
		let destination: DriveRow | null = null;
		if (typeof body.parentId === "string" && body.parentId) {
			destination = await getDriveItem(db, body.parentId);
			if (!destination || destination.ownerId !== user.id || destination.kind !== "folder" || destination.trashedAt || destination.uploadId) {
				return NextResponse.json({ error: "Folder not found" }, { status: 404 });
			}
		}
		const chain = destination ? new Set((await getDriveChain(db, destination)).map((row) => row.id)) : new Set<string>();
		const targets: DriveRow[] = [];
		ordered.forEach((row, index) => {
			if (!permitted(row, ids[index]!)) return;
			if (chain.has(row.id)) {
				fail(row.id, "move_into_itself");
				return;
			}
			const changed = row.parentId !== (destination?.id ?? null) || !!row.trashedAt;
			succeed(row.id, changed);
			if (changed) targets.push(row);
		});
		// Moving a trashed item also takes it out of the trash.
		if (targets.length) await update(targets, { parentId: destination?.id ?? null, trashedAt: null });
		return respond();
	}

	if (action === "rename") {
		const spec = validateBulkRenameSpec(body.rename);
		if (!spec) return NextResponse.json({ error: "Invalid rename pattern" }, { status: 400 });
		const candidates: DriveRow[] = [];
		ordered.forEach((row, index) => {
			if (permitted(row, ids[index]!)) candidates.push(row);
		});
		const plan = planBulkRename(
			candidates.map((row) => ({ id: row.id, name: row.name, kind: row.kind, group: `${row.ownerId}\n${row.parentId ?? ""}` })),
			spec,
		);
		// Names already taken by siblings outside the renaming set block the rename.
		const renamingIds = new Set(plan.filter((entry) => entry.to).map((entry) => entry.id));
		const parentIds = [...new Set(candidates.map((row) => row.parentId).filter((id): id is string => !!id))];
		const rootOwners = [...new Set(candidates.filter((row) => !row.parentId).map((row) => row.ownerId))];
		const siblings: { id: string; name: string; parentId: string | null; ownerId: string }[] = [];
		if (parentIds.length || rootOwners.length) {
			const conditions = [
				...(parentIds.length ? [inArray(driveItems.parentId, parentIds)] : []),
				...(rootOwners.length ? [and(isNull(driveItems.parentId), inArray(driveItems.ownerId, rootOwners))!] : []),
			];
			siblings.push(...await db.select({ id: driveItems.id, name: driveItems.name, parentId: driveItems.parentId, ownerId: driveItems.ownerId })
				.from(driveItems).where(or(...conditions)).limit(5000));
		}
		const taken = new Set(
			siblings.filter((sibling) => !renamingIds.has(sibling.id))
				.map((sibling) => `${sibling.ownerId}\n${sibling.parentId ?? ""}\n${sibling.name.toLowerCase()}`),
		);
		for (const entry of plan) {
			const row = byId.get(entry.id)!;
			if (!entry.to) {
				fail(entry.id, entry.error ?? "invalid_name");
				continue;
			}
			if (taken.has(`${row.ownerId}\n${row.parentId ?? ""}\n${entry.to.toLowerCase()}`)) {
				fail(entry.id, "name_collision");
				continue;
			}
			await db.update(driveItems).set({ name: entry.to, updatedAt: new Date() }).where(eq(driveItems.id, entry.id));
			succeed(entry.id, true, entry.to);
		}
		return respond();
	}

	if (action === "share") {
		const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
		const role = body.role === "edit" ? "edit" : body.role === "comment" ? "comment" : "view";
		if (!email) return NextResponse.json({ error: "Enter an email address" }, { status: 400 });
		const [target] = await db.select({ id: users.id, disabled: users.disabled, deletedAt: users.deletedAt }).from(users).where(eq(users.email, email)).limit(1);
		if (!target || target.disabled || target.deletedAt) return NextResponse.json({ error: "No account uses that email address" }, { status: 404 });
		if (target.id === user.id) return NextResponse.json({ error: "You already own these items" }, { status: 400 });
		for (let index = 0; index < ordered.length; index += 1) {
			const row = ordered[index]!;
			if (!permitted(row, ids[index]!)) continue;
			if (row.trashedAt) {
				fail(row.id, "trashed");
				continue;
			}
			await db.insert(driveShares).values({ id: newId("dshr"), itemId: row.id, userId: target.id, role })
				.onConflictDoUpdate({ target: [driveShares.itemId, driveShares.userId], set: { role } });
			succeed(row.id);
		}
		return respond();
	}

	if (action === "star" || action === "unstar") {
		await env.DB.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_stars (
				user_id TEXT NOT NULL, item_id TEXT NOT NULL, created_at BIGINT NOT NULL,
				PRIMARY KEY (user_id, item_id)
			)`,
		).run();
		for (let index = 0; index < ordered.length; index += 1) {
			const row = ordered[index]!;
			if (!permitted(row, ids[index]!)) continue;
			if (action === "unstar") {
				await env.DB.prepare("DELETE FROM ep_drive_stars WHERE user_id = ? AND item_id = ?").bind(user.id, row.id).run();
			} else {
				const existing = await env.DB.prepare("SELECT item_id FROM ep_drive_stars WHERE user_id = ? AND item_id = ? LIMIT 1")
					.bind(user.id, row.id).first<{ item_id?: string }>().catch(() => null);
				if (!existing?.item_id) {
					await env.DB.prepare("INSERT INTO ep_drive_stars (user_id, item_id, created_at) VALUES (?, ?, ?)")
						.bind(user.id, row.id, Date.now()).run();
				}
			}
			succeed(row.id);
		}
		return respond();
	}

	if (action === "label" || action === "unlabel") {
		const labelId = typeof body.labelId === "string" ? body.labelId : "";
		if (!labelId || !(await ownsDriveLabel(env.DB, user.id, labelId))) {
			return NextResponse.json({ error: "Label not found" }, { status: 404 });
		}
		for (let index = 0; index < ordered.length; index += 1) {
			const row = ordered[index]!;
			if (!permitted(row, ids[index]!)) continue;
			await setDriveLabelOnItem(env.DB, labelId, row.id, action === "label");
			succeed(row.id);
		}
		return respond();
	}

	// zip: expand folders, check every file, skip (and report) what cannot go in.
	const skipped: string[] = [];
	const entries: ZipEntry[] = [];
	let totalBytes = 0;
	const roots: DriveRow[] = [];
	ordered.forEach((row, index) => {
		const label = row?.name ?? ids[index]!;
		if (permitted(row, ids[index]!)) roots.push(row);
		else skipped.push(`${label} (no access)`);
	});
	const descendants = await collectDriveDescendants(db, roots.filter((row) => row.kind === "folder").map((row) => row.id));
	const everything = new Map<string, DriveRow>();
	for (const row of [...roots, ...descendants]) everything.set(row.id, row);
	const pathOf = (row: DriveRow): string => {
		const parts = [row.name];
		let current = row;
		while (current.parentId && everything.has(current.parentId)) {
			current = everything.get(current.parentId)!;
			parts.unshift(current.name);
		}
		return parts.join("/");
	};
	const files = [...everything.values()]
		.filter((row) => row.kind === "file" && !row.uploadId)
		.sort((a, b) => pathOf(a).localeCompare(pathOf(b)));
	for (const file of files) {
		const path = pathOf(file);
		if (entries.length >= MAX_ZIP_FILES) {
			skipped.push(`${path} (archive limit of ${MAX_ZIP_FILES} files)`);
			continue;
		}
		if (totalBytes + file.size > MAX_ZIP_TOTAL_BYTES) {
			skipped.push(`${path} (archive size limit)`);
			continue;
		}
		if (!(await getDriveRole(db, user.id, file))) {
			skipped.push(`${path} (no access)`);
			continue;
		}
		if (await isQuarantined(env, file.id)) {
			skipped.push(`${path} (quarantined)`);
			continue;
		}
		let bytes: Uint8Array | null;
		try {
			bytes = await loadDriveFileBytes(env, file);
		} catch (error) {
			if (!isDriveEncryptionError(error)) throw error;
			skipped.push(`${path} (cannot decrypt)`);
			continue;
		}
		if (!bytes) {
			skipped.push(`${path} (missing from storage)`);
			continue;
		}
		// Native files carry this instance's metadata out of the archive too,
		// like a single-file download.
		bytes = embedNativeFileMetadata(file.name, file.contentType ?? "", bytes, {
			instance: nativeMetadataInstance(env.APP_URL, request),
			fileId: file.id,
		});
		// The stored size checked above can understate the real bytes
		// (metadata embedding, stale size); enforce the cap on what was
		// actually loaded too.
		if (totalBytes + bytes.byteLength > MAX_ZIP_TOTAL_BYTES) {
			skipped.push(`${path} (archive size limit)`);
			continue;
		}
		totalBytes += bytes.byteLength;
		entries.push({ path, bytes, modifiedAt: file.updatedAt });
	}
	if (!entries.length) {
		return NextResponse.json({ error: "Nothing in the selection can be downloaded", skipped }, { status: 400 });
	}
	if (skipped.length) {
		entries.push({
			path: "skipped-files.txt",
			bytes: new TextEncoder().encode(`These items were not included in the archive:\n\n${skipped.join("\n")}\n`),
		});
	}
	const zip = buildZip(entries);
	const stamp = new Date().toISOString().slice(0, 10);
	return new Response(Buffer.from(zip), {
		headers: {
			"Content-Type": "application/zip",
			"Content-Disposition": driveContentDisposition(`drive-${stamp}.zip`, false),
			"Content-Length": String(zip.byteLength),
			"X-Drive-Zip-Files": String(entries.length - (skipped.length ? 1 : 0)),
			"X-Drive-Zip-Skipped": String(skipped.length),
			"Cache-Control": "private, no-store",
		},
	});
}

export const POST = appGate("app-drive", postHandler);
