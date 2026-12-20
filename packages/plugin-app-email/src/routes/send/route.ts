import { NextResponse } from "next/server";
import { getEnv } from "@mailflare/plugin-sdk/host/lib/cloudflare";
import { requireUser } from "@mailflare/plugin-sdk/host/lib/auth/cookies";
import { sendEmailSchema } from "@mailflare/plugin-sdk/host/lib/validators";
import { sendEmail } from "@mailflare/plugin-sdk/host/lib/email/send";
import { SuppressedRecipientError, suppressedRecipientBody } from "@mailflare/plugin-sdk/host/lib/deliverability/suppression-utils";
import { isPastSchedule, parseSendRequest } from "./utils";
import { RequestBodyTooLargeError } from "@mailflare/plugin-sdk/host/lib/http/errors";
import { requestBodyLimit } from "@mailflare/plugin-sdk/host/lib/email/attachment-limits";
import { getOutboundAttachmentMaxMb } from "@mailflare/plugin-sdk/host/lib/email/attachment-policy";
import { getSendErrorStatus } from "@mailflare/plugin-sdk/host/app/api/send/error-utils";
import { getDb } from "@mailflare/plugin-sdk/host/db";
import { agentDraftMetadata, messages } from "@mailflare/plugin-sdk/host/db/schema";
import { eq } from "drizzle-orm";
import { loadMessageAttachmentRefs } from "@mailflare/plugin-sdk/host/lib/email/attachments";
import { userOwnsDraft } from "../drafts/utils";
import { getRequestLocale } from "@mailflare/plugin-sdk/host/lib/i18n/server";
import { resolveUploadedRequest } from "@mailflare/plugin-sdk/host/lib/uploads/direct";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";
import {
	createConfidentialMessage,
	parseMergeCsv,
	renderMergeTemplate,
} from "@mailflare/plugin-sdk/host/lib/email/wave1";
import { getEmailAddressList } from "@mailflare/plugin-sdk/host/lib/email/address";

async function postHandler(request: Request) {
	const env = getEnv();
	const user = await requireUser(env, request);
	let input;
	try {
		const limit = requestBodyLimit(await getOutboundAttachmentMaxMb(env));
		input = await parseSendRequest(await resolveUploadedRequest(env, request, user.id, limit), limit);
	} catch (error) {
		const status = error instanceof RequestBodyTooLargeError ? 413 : 400;
		return NextResponse.json({ error: "Invalid send request" }, { status });
	}
	const { attachments = [], draftId, mailMergeCsv, confidentialDays, ...fields } = input;
	const parsed = sendEmailSchema.omit({ attachments: true }).safeParse(fields);
	if (!parsed.success) {
		return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	}

	if (isPastSchedule(parsed.data.scheduledAt)) {
		return NextResponse.json({ error: "Scheduled time has already passed" }, { status: 400 });
	}

	// Files already stored on the draft (a forwarded message's attachments) ride
	// along with whatever the composer uploaded in this request.
	if (draftId) {
		const db = getDb(env);
		const [draft] = await db.select().from(messages).where(eq(messages.id, draftId)).limit(1);
		if (!userOwnsDraft(draft, user.id)) {
			return NextResponse.json({ error: "Draft not found" }, { status: 404 });
		}
		const [agent] = await db.select({ draftId: agentDraftMetadata.draftId }).from(agentDraftMetadata).where(eq(agentDraftMetadata.draftId, draftId)).limit(1);
		if (agent) return NextResponse.json({ error: "Review and confirm this AI draft before sending" }, { status: 409 });
		attachments.push(...(await loadMessageAttachmentRefs(env, draftId)));
	}

	try {
		const origin = new URL(request.url).origin;
		const locale = await getRequestLocale();
		const confidential = typeof confidentialDays === "number" && confidentialDays > 0;
		if (confidential && attachments.length > 0) {
			return NextResponse.json(
				{ error: "Confidential mode does not support attachments yet" },
				{ status: 400 },
			);
		}

		// One personalised message per recipient. In confidential mode the body
		// never leaves the server: the recipient gets a secure link and the
		// access code is returned to the sender to share out of band.
		const sendOne = async (recipient: string, subject: string, html: string | undefined, text: string | undefined, personalised = false) => {
			if (!confidential) {
				return sendEmail(env, {
					userId: user.id,
					...parsed.data,
					// A personalised copy goes to its row's recipient only.
					...(personalised ? { cc: undefined, bcc: undefined } : {}),
					to: recipient,
					subject,
					html,
					text,
					attachments,
					publicOrigin: origin,
					locale,
				});
			}
			const created = await createConfidentialMessage(env.DB, {
				ownerUserId: user.id,
				mailboxId: parsed.data.mailboxId,
				recipient,
				subject,
				html: html ?? null,
				text: text ?? null,
				expiresInDays: confidentialDays ?? 7,
			});
			const link = `${origin}/mail/confidential/${created.id}`;
			const expiry = new Date(created.expiresAt).toISOString().slice(0, 10);
			const result = await sendEmail(env, {
				userId: user.id,
				...parsed.data,
				to: recipient,
				cc: undefined,
				bcc: undefined,
				subject,
				html: `<p>You received a confidential message.</p><p><a href="${link}">Open the secure message</a></p><p>It expires on ${expiry}. The sender will share the access code with you separately.</p>`,
				text: `You received a confidential message. Open it securely: ${link} (expires ${expiry}). The sender will share the access code with you separately.`,
				attachments: [],
				publicOrigin: origin,
				locale,
			});
			return { ...result, confidentialId: created.id, confidentialCode: created.code, confidentialRecipient: recipient };
		};

		if (mailMergeCsv?.trim()) {
			const rows = parseMergeCsv(mailMergeCsv);
			const results: Awaited<ReturnType<typeof sendOne>>[] = [];
			for (const row of rows) {
				results.push(await sendOne(
					row.email,
					renderMergeTemplate(parsed.data.subject, row.fields),
					parsed.data.html ? renderMergeTemplate(parsed.data.html, row.fields, true) : undefined,
					parsed.data.text ? renderMergeTemplate(parsed.data.text, row.fields) : undefined,
					true,
				));
			}
			return NextResponse.json({
				...results[0],
				mergeCount: results.length,
				messageIds: results.map((result) => result.messageId),
				confidential: results
					.filter((result) => "confidentialCode" in result)
					.map((result) => ({
						recipient: (result as { confidentialRecipient: string }).confidentialRecipient,
						code: (result as { confidentialCode: string }).confidentialCode,
					})),
			});
		}

		if (confidential) {
			const recipients = parsed.data.to.flatMap((value) => getEmailAddressList(value));
			if (recipients.length === 0) return NextResponse.json({ error: "At least one recipient is required" }, { status: 400 });
			const results: Awaited<ReturnType<typeof sendOne>>[] = [];
			for (const recipient of recipients) {
				results.push(await sendOne(recipient, parsed.data.subject, parsed.data.html, parsed.data.text));
			}
			return NextResponse.json({
				...results[0],
				messageIds: results.map((result) => result.messageId),
				confidential: results.map((result) => ({
					recipient: (result as { confidentialRecipient: string }).confidentialRecipient,
					code: (result as { confidentialCode: string }).confidentialCode,
				})),
			});
		}

		const result = await sendEmail(env, {
			userId: user.id,
			...parsed.data,
			attachments,
			publicOrigin: origin,
			locale,
		});
		return NextResponse.json(result);
	} catch (err) {
		if (err instanceof SuppressedRecipientError) return NextResponse.json(suppressedRecipientBody(err), { status: 422 });
		const message = err instanceof Error ? err.message : "Send failed";
		return NextResponse.json({ error: message }, { status: getSendErrorStatus(message) });
	}
}

export const POST = appGate("app-email", postHandler);
