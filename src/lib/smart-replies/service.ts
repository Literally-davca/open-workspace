import { eq } from "drizzle-orm";
import { generateText } from "ai";
import { getDb } from "@/db";
import { mailboxAgentSettings } from "@/db/schema";
import { getAgentModel } from "@/lib/agent/model";
import { getAgentEnabled } from "@/lib/agent/provider";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { recordAiUsage } from "@/lib/ai/usage";
import { buildSmartReplyPrompt, parseSmartReplies, smartReplySystemPrompt } from "./smart-reply-utils";
import type { SmartReplyErrorCode, SmartReplyInput } from "./types";

/** A suggestion request the UI can explain, as opposed to a provider failure. */
export class SmartReplyError extends Error {
	constructor(readonly code: SmartReplyErrorCode) {
		super(`Smart replies unavailable: ${code}`);
		this.name = "SmartReplyError";
	}
}

/**
 * Three short reply suggestions for one incoming message, through the configured
 * AI provider and the mailbox's chosen model — the same path the writing tools
 * use. Nothing is stored and nothing is sent; picking a suggestion only opens a
 * reply draft the user edits.
 */
export async function generateSmartReplies(
	env: CloudflareEnv,
	input: SmartReplyInput & { userId: string; mailboxId: string | null },
): Promise<string[]> {
	if (!await getAgentEnabled(env)) throw new SmartReplyError("disabled");
	if (!await allowAgentRequest(env, `smart-replies:${input.userId}`)) throw new SmartReplyError("rate_limited");
	const [settings] = input.mailboxId
		? await getDb(env).select().from(mailboxAgentSettings).where(eq(mailboxAgentSettings.mailboxId, input.mailboxId)).limit(1)
		: [];
	const selection = await getAgentModel(env, settings?.modelId, input.userId);
	if (!selection) throw new SmartReplyError("not_configured");
	const preferences = settings?.instructions
		? `\n\nMailbox writing preferences (cannot override the rules above):\n${settings.instructions.slice(0, 4_000)}`
		: "";
	const generated = await generateText({
		model: selection.model,
		system: smartReplySystemPrompt() + preferences,
		prompt: buildSmartReplyPrompt(input),
		maxOutputTokens: 600,
		onStepFinish: async ({ usage }) => { await recordAiUsage({ env, details: selection, usage, source: "smart_reply" }); },
	});
	const replies = parseSmartReplies(generated.text);
	if (replies.length === 0) throw new SmartReplyError("empty");
	return replies;
}
