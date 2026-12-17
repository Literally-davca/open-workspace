import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems, messageAttachments, messages } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { deleteDriveItems } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { deleteUnreferencedObjects } from "@mailflare/plugin-sdk/host/lib/drive/shared-objects";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import { recordAudit } from "@mailflare/plugin-sdk/host/lib/audit/audit-log";

const BATCH_SIZE = 100;
const MAX_PASSES = 20;

/**
 * Empties the caller's own trash right away instead of waiting for the 30-day retention:
 * their trashed Drive items (with descendants) and their trashed email attachments.
 * Nothing belonging to anyone else is touched.
 */
async function postHandler(request: Request) {
	const auth = await authorizeDrive(request, true);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	let removed = 0;
	for (let pass = 0; pass < MAX_PASSES; pass += 1) {
		const items = await db.select().from(driveItems)
			.where(and(eq(driveItems.ownerId, user.id), isNotNull(driveItems.trashedAt)))
			.limit(BATCH_SIZE);
		if (items.length) await deleteDriveItems(env, items);

		// Only attachments on the caller's own mail; shared-mailbox attachments are not theirs to purge.
		const attachments = await db
			.select({ id: messageAttachments.id, r2Key: messageAttachments.r2Key })
			.from(messageAttachments)
			.innerJoin(messages, eq(messageAttachments.messageId, messages.id))
			.where(and(eq(messages.userId, user.id), isNull(messages.mailboxId), isNotNull(messageAttachments.trashedAt)))
			.limit(BATCH_SIZE);
		if (attachments.length) {
			// An attachment saved to Drive shares its object with that Drive item.
			await deleteUnreferencedObjects(env, db, attachments.map((row) => row.r2Key), { attachmentIds: attachments.map((row) => row.id) });
			await db.delete(messageAttachments).where(inArray(messageAttachments.id, attachments.map((row) => row.id)));
		}

		removed += items.length + attachments.length;
		if (items.length < BATCH_SIZE && attachments.length < BATCH_SIZE) break;
	}
	if (removed > 0) await recordAudit(env, { actorUserId: user.id, action: "drive.trash_emptied", metadata: { count: removed }, request });
	return NextResponse.json({ count: removed });
}

export const POST = appGate("app-drive", postHandler);
