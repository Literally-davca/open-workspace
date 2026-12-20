import { eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { messages } from "@/db/schema";
import { markAccountMessageDeleted } from "@/lib/mail-accounts";
import { deleteMessageAttachmentObjects } from "@/lib/email/attachments";
import { assertNotHeld } from "@/lib/vault/holds";

/**
 * Remove every external object owned by a message before deleting its row.
 *
 * An active OpenVault legal hold covering the message (its owner, the mail
 * source, or the message itself) refuses the delete with a VaultHoldError
 * before anything is removed — this is the funnel for bulk/empty-trash
 * permanent mail deletion, so the hold wins there too.
 */
export async function deleteMessageWithObjects(
	env: CloudflareEnv,
	db: AppDatabase,
	id: string,
	rawR2Key: string | null,
): Promise<void> {
	const [owner] = await db
		.select({ userId: messages.userId })
		.from(messages)
		.where(eq(messages.id, id))
		.limit(1);
	if (owner) await assertNotHeld(env.DB, "mail", [{ id, ownerId: owner.userId }]);
	await markAccountMessageDeleted(env, id);
	await deleteMessageAttachmentObjects(env, id);
	if (rawR2Key) await env.BUCKET.delete(rawR2Key);
	await db.delete(messages).where(eq(messages.id, id));
}
