import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { driveShares, users } from "@/db/schema";
import { getDriveChain } from "@/lib/drive/access";
import type { DriveRow } from "@/lib/drive/types";
import { sendPushContent } from "@/lib/push/server";
import { classifyDriveFile, workspaceFileUrl } from "@/lib/workspace/files";
import { extractMentions, mentionMatchesPerson } from "@/lib/workspace/doc-review";

type Db = ReturnType<typeof getDb>;

export type ItemPerson = { userId: string; name: string; email: string };

/**
 * Additive schema for anchored/threaded comments and suggestions. Follows
 * the existing ep_* pattern (CREATE IF NOT EXISTS + best-effort ALTERs) so
 * no migration bundle change is needed and old installs upgrade in place.
 */
export async function ensureReviewTables(db: D1Database): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_comments (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				author_name TEXT NOT NULL,
				body TEXT NOT NULL,
				created_at BIGINT NOT NULL,
				parent_id TEXT,
				anchor TEXT,
				mentions TEXT NOT NULL DEFAULT '[]',
				resolved_at BIGINT,
				resolved_by TEXT
			)`,
		)
		.run();
	for (const ddl of [
		`ALTER TABLE ep_drive_comments ADD COLUMN parent_id TEXT`,
		`ALTER TABLE ep_drive_comments ADD COLUMN anchor TEXT`,
		`ALTER TABLE ep_drive_comments ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE ep_drive_comments ADD COLUMN resolved_at BIGINT`,
		`ALTER TABLE ep_drive_comments ADD COLUMN resolved_by TEXT`,
	]) {
		await db.prepare(ddl).run().catch(() => undefined);
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_drive_suggestions (
				id TEXT PRIMARY KEY,
				item_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				author_name TEXT NOT NULL,
				original TEXT NOT NULL DEFAULT '',
				replacement TEXT NOT NULL DEFAULT '',
				anchor TEXT,
				status TEXT NOT NULL DEFAULT 'pending',
				created_at BIGINT NOT NULL,
				decided_by TEXT,
				decided_at BIGINT
			)`,
		)
		.run();
}

/** Everyone who can already see the item: the owner plus share holders on it or any ancestor folder. */
export async function getItemPeople(db: Db, item: DriveRow): Promise<ItemPerson[]> {
	const chain = await getDriveChain(db, item);
	const shares = await db
		.select({ userId: driveShares.userId })
		.from(driveShares)
		.where(inArray(driveShares.itemId, chain.map((entry) => entry.id)));
	const ids = [...new Set([item.ownerId, ...shares.map((share) => share.userId)])];
	const rows = await db
		.select({ id: users.id, name: users.name, email: users.email, disabled: users.disabled, deletedAt: users.deletedAt })
		.from(users)
		.where(inArray(users.id, ids));
	return rows
		.filter((row) => !row.disabled && !row.deletedAt)
		.map((row) => ({ userId: row.id, name: row.name || row.email, email: row.email }));
}

/**
 * Resolves @mentions in a body to people who already have access — a
 * mention can never notify (or leak the file name to) someone without it.
 */
export function resolveMentions(body: string, people: ItemPerson[], excludeUserId: string): ItemPerson[] {
	const tokens = extractMentions(body);
	if (tokens.length === 0) return [];
	return people.filter(
		(person) => person.userId !== excludeUserId && tokens.some((token) => mentionMatchesPerson(token, person)),
	);
}

export function itemUrl(item: DriveRow): string {
	const kind = classifyDriveFile(item.name, item.contentType);
	return kind ? workspaceFileUrl(kind, item.id) : "/drive";
}

/** Best-effort Web Push through the existing notification system; never blocks the write. */
export async function notifyPeople(
	env: CloudflareEnv,
	item: DriveRow,
	userIds: string[],
	content: { title: string; body: string; tag: string },
): Promise<void> {
	const targets = [...new Set(userIds)].filter(Boolean);
	if (targets.length === 0) return;
	await sendPushContent(env, targets, { ...content, url: itemUrl(item) }).catch(() => undefined);
}
