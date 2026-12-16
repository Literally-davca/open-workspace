import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { messages } from "@mailflare/plugin-sdk/host/db/schema";
import { getCurrentUser } from "@mailflare/plugin-sdk/host/lib/auth/cookies";
import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { isOthersDraft } from "@mailflare/plugin-sdk/host/lib/email/draft-access";
import { htmlToReadableText } from "@mailflare/plugin-sdk/host/lib/email/reply-content-utils";
import { getMailboxAccessLevel } from "@mailflare/plugin-sdk/host/lib/mailboxes/access";
import { generateSmartReplies, SmartReplyError } from "@mailflare/plugin-sdk/host/lib/smart-replies/service";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

type RouteContext = { params: Promise<{ messageId: string }> };

const ERROR_STATUS = { disabled: 403, not_configured: 503, rate_limited: 429, empty: 502 } as const;

/**
 * Three AI reply suggestions for one incoming message. POST because it costs a
 * provider call; the reader only asks when the user taps the button, and the
 * answer is never stored — picking a suggestion opens an editable reply draft.
 */
async function postHandler(request: Request, context: RouteContext) {
	const { messageId } = await context.params;
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const db = getDb(env);
	const [message] = await db
		.select({
			id: messages.id,
			userId: messages.userId,
			mailboxId: messages.mailboxId,
			direction: messages.direction,
			status: messages.status,
			privateDraft: messages.privateDraft,
			fromAddr: messages.fromAddr,
			subject: messages.subject,
			textBody: messages.textBody,
			htmlBody: messages.htmlBody,
		})
		.from(messages)
		.where(eq(messages.id, messageId))
		.limit(1);
	const access = message?.mailboxId ? await getMailboxAccessLevel(db, user, message.mailboxId) : null;
	if (!message || isOthersDraft(message, user.id) || !access?.canRead) {
		return NextResponse.json({ error: "Message not found" }, { status: 404 });
	}
	if (message.direction !== "inbound") {
		return NextResponse.json({ error: "Suggestions are only for incoming mail" }, { status: 400 });
	}
	const bodyText = (message.textBody?.trim() || htmlToReadableText(message.htmlBody)).trim();
	if (!bodyText) return NextResponse.json({ error: "The message has no readable body", code: "empty" }, { status: 422 });
	const body = (await request.json().catch(() => null)) as { language?: unknown } | null;
	const language = typeof body?.language === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(body.language) ? body.language : null;
	try {
		const replies = await generateSmartReplies(env, {
			userId: user.id,
			mailboxId: message.mailboxId,
			subject: message.subject,
			fromAddr: message.fromAddr,
			bodyText,
			language,
		});
		return NextResponse.json({ replies });
	} catch (error) {
		if (error instanceof SmartReplyError) {
			return NextResponse.json({ error: "Smart replies are unavailable", code: error.code }, { status: ERROR_STATUS[error.code] });
		}
		throw error;
	}
}

export const POST = appGate("app-email", postHandler);
