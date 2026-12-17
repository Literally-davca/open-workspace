import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { messages } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";
import { adjustWritingProposal, STYLE_ADJUSTMENTS } from "@/lib/agent/writing-tools";
import {
	ADDRESS_FORMS, WRITING_LANGUAGES, deleteRecipientRule, learnWritingStyle,
	listRecipientRules, listWritingProfiles, saveWritingProfile, upsertRecipientRule,
} from "@/lib/agent/writing-style";

/*
 * Writing style settings: editable cs/en profiles, the learning consent, and
 * per-recipient rules. Learning reads sent mail from a mailbox the user can
 * read, only after consent is stored, and keeps only the summarised profile.
 * The adjust action backs the proposal card's formálněji/hovorověji/kratší
 * buttons; it regenerates an unapproved proposal and never sends anything.
 */

const profileSchema = z.object({
	action: z.literal("profile"),
	language: z.enum(WRITING_LANGUAGES),
	profileText: z.string().max(8_000).optional(),
	learnConsent: z.boolean().optional(),
});
const ruleSchema = z.object({
	action: z.literal("rule"),
	recipient: z.string().trim().min(1).max(320),
	addressForm: z.enum(ADDRESS_FORMS).default("neutral"),
	greeting: z.string().max(200).optional(),
	signOff: z.string().max(200).optional(),
	formalityShift: z.number().int().min(-2).max(2).default(0),
	language: z.enum(WRITING_LANGUAGES).nullable().optional(),
	notes: z.string().max(1_000).optional(),
});
const schema = z.discriminatedUnion("action", [
	profileSchema,
	ruleSchema,
	z.object({ action: z.literal("delete-rule"), recipient: z.string().trim().min(1).max(320) }),
	z.object({ action: z.literal("learn"), mailboxId: z.string().min(1) }),
	z.object({ action: z.literal("adjust"), toolMessageId: z.string().min(1), adjustment: z.enum(STYLE_ADJUSTMENTS) }),
]);

export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	const [profiles, rules] = await Promise.all([
		listWritingProfiles(env.DB, user.id),
		listRecipientRules(env.DB, user.id),
	]);
	return Response.json({ profiles, rules });
}

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = schema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
	try {
		if (parsed.data.action === "profile") {
			const profile = await saveWritingProfile(env.DB, user.id, parsed.data);
			return Response.json({ profile });
		}
		if (parsed.data.action === "rule") {
			const rule = await upsertRecipientRule(env.DB, user.id, parsed.data);
			return Response.json({ rule });
		}
		if (parsed.data.action === "delete-rule") {
			return Response.json({ removed: await deleteRecipientRule(env.DB, user.id, parsed.data.recipient) });
		}
		if (parsed.data.action === "adjust") {
			return Response.json(await adjustWritingProposal(env, user, parsed.data.toolMessageId, parsed.data.adjustment));
		}
		// learn: consent must already be stored for at least one language.
		const profiles = await listWritingProfiles(env.DB, user.id);
		if (!profiles.some((profile) => profile.learnConsent)) {
			return Response.json({ error: "Learning from sent mail needs your consent first" }, { status: 403 });
		}
		const db = getDb(env);
		const access = await getMailboxAccessLevel(db, user, parsed.data.mailboxId);
		if (!access?.canRead) return Response.json({ error: "Mailbox not found" }, { status: 404 });
		const sent = await db.select({ toAddr: messages.toAddr, textBody: messages.textBody, htmlBody: messages.htmlBody })
			.from(messages)
			.where(and(eq(messages.mailboxId, parsed.data.mailboxId), eq(messages.direction, "outbound"), eq(messages.status, "sent")))
			.orderBy(desc(messages.createdAt)).limit(60);
		const result = await learnWritingStyle(env, user.id, sent);
		return Response.json(result);
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not save" }, { status: 409 });
	}
}
