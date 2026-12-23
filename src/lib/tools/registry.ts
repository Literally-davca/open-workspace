import type { ToolEntry } from "@mailflare/plugin-sdk";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolSet } from "ai";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth/types";
import type { McpPrincipal } from "@/lib/mcp/types";
import { activePlugins } from "@/lib/apps/registers";
import { ToolFailure } from "./errors";
import type { ToolRunContext } from "./types";
import { workspaceTools } from "./workspace-tools";
import { moduleTools } from "./module-tools";
import { driveFileTools } from "./drive-file-tool";
import { ragTools } from "@/lib/rag/tool";
import { driveSearchTools } from "@/lib/drive-search/tool";
import { writingTools } from "@/lib/agent/writing-tools";
import { productivityTools } from "@/lib/agent/productivity-tools";
import { tablesTools } from "@/lib/tables/tools";
import { dashboardsTools } from "@/lib/dashboards/tools";
import { crmTools } from "@/lib/crm/tools";
import { accountingTools } from "@/lib/accounting/tools";
import { warehouseTools } from "@/lib/warehouse/tools";
import { personalizationTools } from "@/lib/agent/personalization-tools";
import { writeTools } from "./write-tools";
import { accessLevelAtLeast, listModuleAccessGrants, resolveModuleAccess, withUserGroups } from "@/lib/workspace/module-access";
import { evaluateToolPolicy, inferToolIsWrite, inferToolModuleId, listAssistantToolPolicies, toolCategory } from "@/lib/agent/tool-policies";
import type { WorkspaceModuleId } from "@/lib/workspace/modules";

/*
 * One registry for every tool: plugins offer theirs (`registers.tools`), the core workspace modules (Keep, Tasks,
 * Forms, Chat) offer theirs from `./workspace-tools.ts`, the newer modules (OpenSites, OpenMind,
 * OpenMarket, OpenAutomate, admin-only OpenGuard/OpenVault) from `./module-tools.ts`, the writing help (reply drafts with a tone,
 * proofreading, improving, translating, summarising) from `@/lib/agent/writing-tools.ts`, and the productivity
 * tools (event extraction from email, day brief, inbox triage) from `@/lib/agent/productivity-tools.ts`. This is the one place
 * that turns them into what the chat Assistant and MCP serve, per request: only modules that are on, only what
 * the account may see. The same definition (name, schema, run) backs both surfaces; `assistant`/`mcp` on an
 * entry only say where it is offered.
 */

const run = (tool: ToolEntry) => tool.run as (context: unknown, input: unknown) => Promise<unknown>;

const RESTRICTED_BY_DEFAULT_MODULES = new Set<string>(["crm", "dashboards", "accounting", "warehouse", "guard", "vault", "sign", "whiteboard"]);

/** A tool plus the policy decision made for this user (confirm_mode). */
export type PolicyToolEntry = ToolEntry & { autoConfirm?: boolean };

/** The tools of every active plugin and enabled core module that this account may see, in plugin order. */
export async function activeTools(env: CloudflareEnv, rawUser: SessionUser): Promise<PolicyToolEntry[]> {
	// Group grants/policies only apply when groupIds are actually loaded.
	const user = await withUserGroups(env.DB, rawUser);
	const [plugins, accessGrants, toolPolicies] = await Promise.all([
		activePlugins(env, (plugin) => !!plugin.registers?.tools),
		listModuleAccessGrants(env.DB),
		listAssistantToolPolicies(env.DB),
	]);
	const lists = await Promise.all([...plugins.map((plugin) => plugin.registers!.tools!()), workspaceTools(env), moduleTools(env), writingTools(env), productivityTools(env), tablesTools(env), dashboardsTools(env), crmTools(env), accountingTools(env), warehouseTools(env), personalizationTools(), writeTools(env)]);
	const out: PolicyToolEntry[] = [];
	for (const tool of [...lists.flat(), ...driveFileTools, ...ragTools, ...driveSearchTools]) {
		if (tool.available && !tool.available(user)) continue;
		const isWrite = inferToolIsWrite(tool);
		const moduleId = inferToolModuleId(tool.name);
		if (moduleId) {
			const hasExplicitRules = accessGrants.some((g) => g.moduleId === moduleId);
			if (hasExplicitRules || RESTRICTED_BY_DEFAULT_MODULES.has(moduleId)) {
				const level = resolveModuleAccess(user, moduleId as WorkspaceModuleId, accessGrants);
				const required = isWrite ? "write" : "read";
				if (!accessLevelAtLeast(level, required)) continue;
			}
		}
		const decision = evaluateToolPolicy(
			user,
			{ name: tool.name, moduleId, category: toolCategory({ name: tool.name, moduleId, isWrite }), isWrite },
			toolPolicies,
		);
		if (!decision.allowed) continue;
		// confirm_mode=auto: the admin explicitly waived the in-chat approval
		// for this tool/user, so the assistant runs it directly (origin auto).
		out.push(decision.confirmMode === "auto" && tool.confirmInChat ? { ...tool, autoConfirm: true } : tool);
	}
	return out;
}

/** One line per tool call, on either surface, so reads and writes done by an agent can be traced afterwards. */
export function auditToolCall(surface: "assistant" | "mcp", tool: string, userId: string, mailboxId?: string) {
	console.info(JSON.stringify({ audit: surface, tool, userId, ...(mailboxId ? { mailboxId } : {}) }));
}

/**
 * The Assistant's share: every tool not marked `assistant: false`, called with the chat's context.
 * A chat with no mailbox (Mail app off, or no mailbox on the account) also drops the tools that need
 * one, so the assistant never offers email actions it cannot run.
 */
export async function assistantPluginTools(env: CloudflareEnv, context: ToolRunContext): Promise<ToolSet> {
	const out: ToolSet = {};
	for (const tool of await activeTools(env, context.user)) {
		if (tool.assistant === false) continue;
		if (!context.mailboxId && (tool.mailbox || tool.mcp?.mailbox)) continue;
		out[tool.name] = { description: tool.description, inputSchema: tool.inputSchema as z.ZodType, execute: async (input: unknown) => { auditToolCall("assistant", tool.name, context.user.id, context.mailboxId || undefined); return run(tool)(tool.autoConfirm ? { ...context, origin: "auto" } : context, input); } } as ToolSet[string];
	}
	return out;
}

const output = (value: unknown, isError = false) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], isError });

/** Mail and calendar text came from third parties; say so in the data the model reads, not only in the server instructions. */
function untrusted(value: unknown) {
	return value && typeof value === "object" && !Array.isArray(value) ? { contentTrust: "untrusted_third_party_content", ...value } : value;
}

function audit(principal: McpPrincipal, tool: string, mailboxId?: string) {
	auditToolCall("mcp", tool, principal.user.id, mailboxId);
}

/** Registers the plugin tools offered over MCP. Scope and mailbox checks happen here, before a tool runs. */
export async function registerPluginMcpTools(server: McpServer, env: CloudflareEnv, principal: McpPrincipal, baseUrl: string, authorization: string): Promise<void> {
	if (!principal.scopes.some((scope) => scope.startsWith("mcp:"))) return;
	for (const tool of await activeTools(env, principal.user)) {
		const mcp = tool.mcp;
		if (!mcp) continue;
		const name = mcp.name ?? tool.name;
		const base = tool.inputSchema as z.ZodObject<z.ZodRawShape>;
		const inputSchema = mcp.mailbox ? z.object({ mailboxId: z.string().min(1), ...base.shape }) : base;
		server.registerTool(name, {
			description: mcp.description ?? tool.description,
			inputSchema,
			annotations: { readOnlyHint: mcp.readOnly, destructiveHint: mcp.destructive, idempotentHint: mcp.idempotent, openWorldHint: mcp.openWorld ?? false },
		}, async (args: Record<string, unknown>) => {
			const mailboxId = mcp.mailbox ? String(args.mailboxId) : undefined;
			if (!mcp.selfChecked && (!principal.scopes.includes(mcp.scope) || (mailboxId && !principal.mailboxIds.includes(mailboxId)))) return output({ error: "Permission denied" }, true);
			if (!mcp.quiet) audit(principal, name, mailboxId);
			const context: ToolRunContext = {
				env, user: principal.user, mailboxId: mailboxId ?? "", origin: "mcp", mcpKeyId: principal.keyId,
				mcp: { keyId: principal.keyId, scopes: principal.scopes, mailboxIds: principal.mailboxIds, canApproveOwnSends: principal.canApproveOwnSends, baseUrl, authorization },
			};
			try {
				const result = await run(tool)(context, args);
				return output(mcp.untrusted ? untrusted(result) : result);
			} catch (error) {
				if (error instanceof ToolFailure) return output({ error: error.message, ...error.data }, true);
				return output({ error: error instanceof Error ? error.message : "Tool failed" }, true);
			}
		});
	}
}
