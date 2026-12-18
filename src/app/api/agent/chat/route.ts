import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { createAgentChatStream } from "@/lib/agent/chat";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { readJsonBody } from "@/lib/http/request";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { agentProviderError } from "@/lib/agent/errors";
import { getRequestLocale } from "@/lib/i18n/server";
import { getRequestTimeZone } from "@/lib/time/utils";
import { temporaryMcpServersSchema } from "@/lib/agent/mcp/schema";
import { chatFilesSchema } from "@/lib/agent/file-tools";
import { parseAssistantContext } from "@/lib/agent/assistant-context";

// mailboxId is optional: without a mailbox (Mail app off, or none on the account) the chat is workspace-scoped.
// context is where the side panel is (app + open item id/name only, never content); it is
// re-validated by parseAssistantContext, so a malformed one degrades to no context, not an error.
const schema = z.object({ mailboxId: z.string().min(1).nullish(), conversationId: z.string().nullish(), text: z.string().trim().max(4_000).default(""), timeZone: z.string().max(80).optional(), currentMessageId: z.string().max(100).nullish(), context: z.unknown().optional(), editorContext: z.unknown().optional(), mcpServers: temporaryMcpServersSchema.optional(), resume: z.boolean().optional(), files: chatFilesSchema.optional() }).refine((body) => body.resume ? !!body.conversationId : !!body.text);

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	if (!await allowAgentRequest(env, `chat:${user.id}`)) return Response.json({ error: "Rate limit exceeded" }, { status: 429 });
	const raw = await readJsonBody(request, 4_000_000).catch(() => null);
	const parsed = schema.safeParse(raw);
	if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
	try {
		const { conversationId, stream } = await createAgentChatStream({ env, user, mailboxId: parsed.data.mailboxId ?? "", origin: "chat" }, parsed.data.text, parsed.data.conversationId ?? undefined, request.signal, getRequestTimeZone(request, user.timeZone), parsed.data.currentMessageId ?? undefined, parsed.data.mcpServers, parsed.data.resume, parsed.data.files, await getRequestLocale(), parseAssistantContext(parsed.data.context), parsed.data.editorContext);
		return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Conversation-Id": conversationId } });
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		if (message === "AI provider is not configured") {
			return Response.json({ error: "AI provider is not configured. An administrator can set one up in Admin \u2192 AI assistant.", code: "provider_not_configured" }, { status: 503 });
		}
		if (message === "Assistant is disabled") {
			return Response.json({ error: "The AI assistant is disabled by an administrator.", code: "assistant_disabled" }, { status: 403 });
		}
		if (message === "Mailbox not found" || message === "Conversation not found") {
			return Response.json({ error: message }, { status: 404 });
		}
		const providerError = agentProviderError(error, await getRequestLocale());
		return Response.json({ error: providerError.message, code: providerError.code }, { status: 400 });
	}
}
