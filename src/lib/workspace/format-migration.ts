import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { recordAudit } from "@/lib/audit/audit-log";
import { legacyFormatMigration, type LegacyFormatMigration } from "@/lib/workspace/files";

/**
 * Migrate-on-open for the `.open*` formats.
 *
 * A file still stored in a legacy native format (`.epdoc`, `.epsheet`, or a
 * `.pptx` deck) is renamed and retyped to its `.open*` format the first time
 * it is opened in its editor. Only the `drive_items` row's name and content
 * type change: the stored bytes, object key, owner, folder, sharing,
 * versions, stars and timestamps are untouched, so nothing about the file
 * moves or is lost.
 *
 * The update is a compare-and-swap on the exact legacy name + content type
 * that was read, which makes it idempotent and safe under concurrency: two
 * editors opening the same legacy file race, one wins the rename (and writes
 * the audit record), the other sees zero updated rows and simply re-reads
 * the already-migrated row. `revision` is bumped so peers polling the file
 * notice the new name; `updatedAt` deliberately stays, because opening a
 * file must not reorder "recent" lists.
 */
export type FormatMigrationResult = {
	migrated: boolean;
	name: string;
	contentType: string;
	revision: number;
	plan: LegacyFormatMigration | null;
};

type MigratableItem = {
	id: string;
	name: string;
	contentType: string;
	revision: number;
};

export async function migrateLegacyWorkspaceFormat(
	env: CloudflareEnv,
	item: MigratableItem,
	actorUserId: string,
	request?: Request,
): Promise<FormatMigrationResult> {
	const plan = legacyFormatMigration(item.name, item.contentType);
	if (!plan) {
		return { migrated: false, name: item.name, contentType: item.contentType, revision: item.revision, plan: null };
	}
	const db = getDb(env);
	const updated = await db
		.update(driveItems)
		.set({ name: plan.newName, contentType: plan.newContentType, revision: sql`${driveItems.revision} + 1` })
		.where(
			and(
				eq(driveItems.id, item.id),
				eq(driveItems.name, item.name),
				eq(driveItems.contentType, item.contentType),
			),
		)
		.returning({ name: driveItems.name, contentType: driveItems.contentType, revision: driveItems.revision });
	if (updated.length === 0) {
		// Lost the race (or the row changed under us): report the current row
		// so the caller answers with the name that is actually stored.
		const [fresh] = await db
			.select({ name: driveItems.name, contentType: driveItems.contentType, revision: driveItems.revision })
			.from(driveItems)
			.where(eq(driveItems.id, item.id))
			.limit(1);
		return {
			migrated: false,
			name: fresh?.name ?? item.name,
			contentType: fresh?.contentType ?? item.contentType,
			revision: fresh?.revision ?? item.revision,
			plan,
		};
	}
	await recordFormatMigrationAudit(env, item.id, plan, actorUserId, request);
	return {
		migrated: true,
		name: updated[0]!.name,
		contentType: updated[0]!.contentType,
		revision: updated[0]!.revision,
		plan,
	};
}

/** Audit record for a completed legacy -> `.open*` migration. */
export async function recordFormatMigrationAudit(
	env: CloudflareEnv,
	itemId: string,
	plan: LegacyFormatMigration,
	actorUserId: string,
	request?: Request,
): Promise<void> {
	await recordAudit(env, {
		actorUserId,
		action: "drive.format_migrated",
		metadata: {
			itemId,
			kind: plan.kind,
			fromExtension: plan.fromExtension,
			toExtension: plan.toExtension,
		},
		request,
	});
}
