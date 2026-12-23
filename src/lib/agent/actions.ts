import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { agentChatMessages, agentConversations } from "@/db/schema";
import type { SessionUser } from "@/lib/auth/types";
import { emailToolSchemas, runEmailTool } from "./tools";
import type { EmailToolName } from "./types";
import { openMcpConnection } from "./mcp/client";
import { listUsableMcpServers, resolveMcpSecret, setMcpAllowedTools } from "./mcp/service";
import type { McpTemporaryServer } from "./mcp/types";
import { applyChange, CHANGE_TOOL_NAMES } from "./change-tools";
import type { AgentChangeToolName } from "./types";
import { activeTools, auditToolCall } from "@/lib/tools/registry";

// A plain union, tried in order: the last entry is the generic registry-tool proposal, whose action is not a literal.
const proposalSchema = z.union([
	z.object({ action: z.literal("move_email"), status: z.literal("pending_approval"), emailIds: z.array(z.string()).length(1), destination: z.enum(["inbox", "archived", "trash", "spam"]) }),
	z.object({ action: z.literal("move_emails"), status: z.literal("pending_approval"), emailIds: z.array(z.string()).min(1).max(20), destination: z.enum(["inbox", "archived", "trash", "spam"]) }),
	z.object({ action: z.literal("mark_email_read"), status: z.literal("pending_approval"), emailId: z.string(), read: z.boolean() }),
	z.object({ action: z.literal("edit_draft"), status: z.literal("pending_approval"), edit: emailToolSchemas.edit_draft }),
	z.object({ action: z.literal("discard_draft"), status: z.literal("pending_approval"), draftId: z.string(), expectedRevision: z.number().int().positive() }),
	z.object({ action: z.literal("mcp_call_tool"), status: z.literal("pending_approval"), serverId: z.string(), serverUrl: z.string(), tool: z.string(), changes: z.record(z.string(), z.unknown()) }),
	z.object({ action: z.enum(CHANGE_TOOL_NAMES as [AgentChangeToolName, ...AgentChangeToolName[]]), status: z.literal("pending_approval"), input: z.record(z.string(), z.unknown()) }),
	// Registry tools flagged confirmInChat (Drive trash, Keep/Tasks/Forms delete, Chat send, contact delete).
	// The action name is checked against the live registry below, so only those tools can ever run this way.
	z.object({ action: z.string().min(1).max(80), status: z.literal("pending_approval"), input: z.record(z.string(), z.unknown()), changes: z.record(z.string(), z.unknown()) }),
]);

type McpProposal = Extract<z.infer<typeof proposalSchema>, { action: "mcp_call_tool" }>;
type ConfirmOptions = { mcpServers?: McpTemporaryServer[]; always?: boolean; deny?: boolean; undo?: boolean; link?: string };

async function runMcpProposal(env: CloudflareEnv, user: SessionUser, proposal: McpProposal, options: ConfirmOptions) {
	// The address must still be the one the user was shown when the call was proposed.
	const server = (await listUsableMcpServers(env, user.id, options.mcpServers)).find((item) => item.id === proposal.serverId && item.url === proposal.serverUrl);
	if (!server) throw new Error("This MCP server is no longer available. Add it again.");
	const result = await openMcpConnection(await resolveMcpSecret(env, user.id, server)).callTool(proposal.tool, proposal.changes);
	if (options.always && server.saved && !server.allowedTools.includes(proposal.tool)) await setMcpAllowedTools(env, user.id, server.id, [...server.allowedTools, proposal.tool]);
	return result;
}

export async function confirmAgentAction(env: CloudflareEnv, user: SessionUser, toolMessageId: string, options: ConfirmOptions = {}) {
	const db = getDb(env);
	const [row] = await db.select({ message: agentChatMessages, conversation: agentConversations }).from(agentChatMessages)
		.innerJoin(agentConversations, eq(agentChatMessages.conversationId, agentConversations.id))
		.where(and(eq(agentChatMessages.id, toolMessageId), eq(agentChatMessages.role, "tool"), eq(agentConversations.userId, user.id))).limit(1);
	if (!row) throw new Error("Action not found");
	if (options.undo) {
		// Undo an approved registry write: the stored result names the inverse
		// tool + input; it must still be offered to this account right now.
		const stored = JSON.parse(row.message.content) as { status?: string; result?: { undo?: { action?: unknown; input?: unknown } } };
		const undoAction = stored.result?.undo?.action;
		const undoInput = stored.result?.undo?.input;
		if (stored.status !== "approved" || typeof undoAction !== "string" || !undoInput || typeof undoInput !== "object" || Array.isArray(undoInput)) {
			throw new Error("This action cannot be undone");
		}
		const claimedUndo = await db.update(agentChatMessages).set({ content: JSON.stringify({ ...stored, status: "processing" }) })
			.where(and(eq(agentChatMessages.id, toolMessageId), eq(agentChatMessages.content, row.message.content))).returning({ id: agentChatMessages.id });
		if (!claimedUndo.length) throw new Error("Action is already being processed");
		try {
			const tool = (await activeTools(env, user)).find((candidate) => candidate.name === undoAction && candidate.confirmInChat);
			if (!tool) throw new Error("Undo is unavailable");
			auditToolCall("assistant", tool.name, user.id, row.conversation.mailboxId ?? undefined);
			const result = await (tool.run as (context: unknown, input: unknown) => Promise<unknown>)({ env, user, mailboxId: row.conversation.mailboxId ?? "", origin: "auto" }, undoInput);
			const updated = { ...stored, status: "undone", undoResult: result };
			await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
			return updated;
		} catch (error) {
			await db.update(agentChatMessages).set({ content: row.message.content }).where(eq(agentChatMessages.id, toolMessageId));
			throw error;
		}
	}
	const proposal = proposalSchema.safeParse(JSON.parse(row.message.content));
	if (!proposal.success || row.message.toolName !== proposal.data.action) throw new Error("Action is unavailable or already approved");
	if (options.deny && proposal.data.action !== "mcp_call_tool" && !("input" in proposal.data && "changes" in proposal.data)) {
		throw new Error("This action cannot be declined");
	}
	const claimed = await db.update(agentChatMessages).set({ content: JSON.stringify({ ...JSON.parse(row.message.content), status: "processing" }) })
		.where(and(eq(agentChatMessages.id, toolMessageId), eq(agentChatMessages.content, row.message.content))).returning({ id: agentChatMessages.id });
	if (!claimed.length) throw new Error("Action is already being processed");
	try {
		if (proposal.data.action === "mcp_call_tool") {
			const { isError, text } = options.deny ? { isError: false, text: "The user declined to run this tool." } : await runMcpProposal(env, user, proposal.data as McpProposal, options);
			const updated = { ...JSON.parse(row.message.content), status: options.deny ? "denied" : isError ? "failed" : "approved", text };
			await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
			return updated;
		}
		if ("input" in proposal.data && "changes" in proposal.data) {
			if (options.deny) {
				const updated = { ...JSON.parse(row.message.content), status: "denied" };
				await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
				return updated;
			}
			// A confirmInChat registry tool the user just approved. It must still be offered to this account
			// (module on, account allowed) and still flagged, and it re-checks ownership when it runs.
			const tool = (await activeTools(env, user)).find((candidate) => candidate.name === proposal.data.action && candidate.confirmInChat);
			if (!tool) throw new Error("Action is unavailable or already approved");
			auditToolCall("assistant", tool.name, user.id, row.conversation.mailboxId ?? undefined);
			const result = await (tool.run as (context: unknown, input: unknown) => Promise<unknown>)({ env, user, mailboxId: row.conversation.mailboxId ?? "", origin: "auto" }, proposal.data.input);
			const updated = { ...JSON.parse(row.message.content), status: "approved", result };
			await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
			return updated;
		}
		if ("input" in proposal.data) {
			await applyChange({ env, user, mailboxId: row.conversation.mailboxId ?? "", origin: "chat" }, proposal.data.action as AgentChangeToolName, proposal.data.input);
			// An unsubscribe page the user still has to finish themselves.
			const updated = { ...JSON.parse(row.message.content), status: "approved", ...(proposal.data.action === "unsubscribe_sender" && options.link ? { link: options.link } : {}) };
			await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
			return updated;
		}
		const input = proposal.data.action === "move_email" ? { emailId: proposal.data.emailIds[0], destination: proposal.data.destination }
			: proposal.data.action === "move_emails" ? { emailIds: proposal.data.emailIds, destination: proposal.data.destination }
			: proposal.data.action === "mark_email_read" ? { emailId: proposal.data.emailId, read: proposal.data.read }
			: proposal.data.action === "edit_draft" ? proposal.data.edit
			: { draftId: (proposal.data as { draftId: string }).draftId, expectedRevision: (proposal.data as { expectedRevision: number }).expectedRevision };
		const result = await runEmailTool({ env, user, mailboxId: row.conversation.mailboxId ?? "", origin: "mcp" }, proposal.data.action as EmailToolName, input);
		// An applied edit lifts the new revision to the top, where the panel offers to review and send it.
		const updated = { ...JSON.parse(row.message.content), status: "approved", result, ...(proposal.data.action === "edit_draft" ? { draftId: proposal.data.edit.draftId, revision: (result as { revision: number }).revision } : {}) };
		await db.update(agentChatMessages).set({ content: JSON.stringify(updated) }).where(eq(agentChatMessages.id, toolMessageId));
		return updated;
	} catch (error) {
		await db.update(agentChatMessages).set({ content: row.message.content }).where(eq(agentChatMessages.id, toolMessageId));
		throw error;
	}
}
