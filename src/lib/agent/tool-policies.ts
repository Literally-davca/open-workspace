/*
 * Admin AI Assistant tool policy engine (ep_assistant_tool_policies).
 * Controls per-module, per-category, or per-tool access ('off' | 'read' | 'write')
 * and confirmation policy ('always' | 'auto') per role, group, or user.
 *
 * Precedence:
 *   Target specificity: tool > category > module
 *   Subject specificity: user > group > role
 */

// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { resolveWorkspaceRole, type WorkspaceRole } from "../auth/roles.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { MODULE_CATEGORY_MAP, type WorkspaceModuleId } from "../workspace/modules.ts";

export const TOOL_POLICY_TARGET_TYPES = ["module", "category", "tool"] as const;
export type ToolPolicyTargetType = (typeof TOOL_POLICY_TARGET_TYPES)[number];

export const TOOL_POLICY_SUBJECT_TYPES = ["role", "group", "user"] as const;
export type ToolPolicySubjectType = (typeof TOOL_POLICY_SUBJECT_TYPES)[number];

export const TOOL_POLICY_ACCESS = ["off", "read", "write"] as const;
export type ToolPolicyAccess = (typeof TOOL_POLICY_ACCESS)[number];

export const TOOL_CONFIRM_MODES = ["always", "auto"] as const;
export type ToolConfirmMode = (typeof TOOL_CONFIRM_MODES)[number];

export type AssistantToolPolicy = {
	id: string;
	targetType: ToolPolicyTargetType;
	targetId: string;
	subjectType: ToolPolicySubjectType;
	subjectId: string;
	access: ToolPolicyAccess;
	confirmMode: ToolConfirmMode;
	updatedAt: number;
};

export type ToolPolicyDecision = {
	allowed: boolean;
	confirmMode: ToolConfirmMode;
};

export type ToolDescriptor = {
	name: string;
	moduleId?: string;
	category?: string;
	isWrite: boolean;
};

export type PolicyUser = {
	id?: string | null;
	role?: string | null;
	isPrimaryAdmin?: boolean | null;
	groupIds?: string[] | null;
};

/** Infer module id from standard tool naming conventions when not explicitly declared. */
export function inferToolModuleId(toolName: string): string | undefined {
	if (toolName.startsWith("crm_")) return "crm";
	if (toolName.startsWith("warehouse_")) return "warehouse";
	if (toolName.startsWith("dashboards_")) return "dashboards";
	if (toolName.startsWith("tables_")) return "tables";
	if (toolName.startsWith("accounting_")) return "accounting";
	if (toolName.includes("_site") || toolName === "create_site" || toolName === "publish_site") return "sites";
	if (toolName.includes("mind_map")) return "mind";
	if (toolName.includes("automate_flow")) return "automate";
	if (toolName.includes("market_addon")) return "market";
	if (toolName.startsWith("guard_")) return "guard";
	if (toolName.startsWith("vault_")) return "vault";
	if (toolName.includes("_note")) return "keep";
	if (toolName.includes("_task")) return "tasks";
	if (toolName.includes("_form")) return "forms";
	if (toolName.includes("_chat_") || toolName.startsWith("chat_")) return "chat";
	if (toolName.startsWith("drive_") || toolName.includes("_drive_") || toolName === "read_drive_file" || toolName === "search_documents") return "drive";
	if (toolName.includes("calendar") || toolName.includes("_event")) return "calendar";
	if (toolName.includes("contact")) return "contacts";
	if (toolName.includes("email") || toolName.includes("_mail") || toolName.includes("draft") || toolName.includes("inbox") || toolName.includes("thread")) return "mail";
	if (toolName.startsWith("booking_")) return "booking";
	if (toolName.startsWith("meet_")) return "meet";
	return undefined;
}

/** Policy category of a tool: its module's category (communication/office/…). */
export function toolCategory(tool: ToolDescriptor): string | undefined {
	if (tool.category) return tool.category;
	const moduleId = tool.moduleId ?? inferToolModuleId(tool.name);
	return moduleId ? MODULE_CATEGORY_MAP[moduleId as WorkspaceModuleId] : undefined;
}

const WRITE_NAME = /(^|_)(create|update|delete|add|remove|set|send|publish|run|toggle|approve|move|trash|edit|draft|propose|convert|import|share|rename|archive|complete|assign)(_|$)/;

/** Whether a tool writes, from its MCP hint, confirm flag, or name. */
export function inferToolIsWrite(tool: { name: string; confirmInChat?: boolean; mcp?: { readOnly?: boolean } }): boolean {
	if (tool.mcp) return tool.mcp.readOnly !== true;
	if (tool.confirmInChat) return true;
	return WRITE_NAME.test(tool.name);
}

const ACCESS_RANK: Record<ToolPolicyAccess, number> = { off: 0, read: 1, write: 2 };

function mostRestrictive(policies: AssistantToolPolicy[]): AssistantToolPolicy | null {
	return policies.reduce<AssistantToolPolicy | null>(
		(best, p) => (!best || ACCESS_RANK[p.access] < ACCESS_RANK[best.access] ? p : best),
		null,
	);
}

function matchSubject(
	policies: readonly AssistantToolPolicy[],
	user: PolicyUser,
	workspaceRole: WorkspaceRole,
): AssistantToolPolicy | null {
	if (user.id) {
		const byUser = policies.find((p) => p.subjectType === "user" && p.subjectId === user.id);
		if (byUser) return byUser;
	}
	const groups = user.groupIds ?? [];
	if (groups.length > 0) {
		const groupSet = new Set(groups);
		// Several group policies: the most restrictive one wins, so adding a
		// user to a restricted group can never widen their tool access.
		const byGroup = mostRestrictive(policies.filter((p) => p.subjectType === "group" && groupSet.has(p.subjectId)));
		if (byGroup) return byGroup;
	}
	const byRole = policies.find((p) => p.subjectType === "role" && p.subjectId === workspaceRole);
	if (byRole) return byRole;
	const wildcard = policies.find((p) => p.subjectType === "role" && p.subjectId === "*");
	return wildcard ?? null;
}

/** Pure policy evaluator for runtime enforcement and unit tests. */
export function evaluateToolPolicy(
	user: PolicyUser,
	tool: ToolDescriptor,
	policies: readonly AssistantToolPolicy[],
): ToolPolicyDecision {
	const workspaceRole = resolveWorkspaceRole({ role: user.role, isPrimaryAdmin: user.isPrimaryAdmin });
	const moduleId = tool.moduleId ?? inferToolModuleId(tool.name);

	const category = toolCategory(tool);
	const candidates: (AssistantToolPolicy | null)[] = [
		matchSubject(policies.filter((p) => p.targetType === "tool" && p.targetId === tool.name), user, workspaceRole),
		category
			? matchSubject(policies.filter((p) => p.targetType === "category" && p.targetId === category), user, workspaceRole)
			: null,
		moduleId
			? matchSubject(policies.filter((p) => p.targetType === "module" && p.targetId === moduleId), user, workspaceRole)
			: null,
	];

	const matched = candidates.find((c): c is AssistantToolPolicy => c !== null) ?? null;
	if (!matched) {
		return { allowed: true, confirmMode: "always" };
	}
	if (matched.access === "off") return { allowed: false, confirmMode: matched.confirmMode };
	if (tool.isWrite && matched.access === "read") return { allowed: false, confirmMode: matched.confirmMode };
	return { allowed: true, confirmMode: matched.confirmMode };
}

type PolicyDb = Pick<D1Database, "prepare">;

export async function ensureToolPoliciesTable(db: PolicyDb): Promise<void> {
	await ensureOnce(db, "ep_assistant_tool_policies", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_assistant_tool_policies (
					id VARCHAR(191) PRIMARY KEY,
					target_type VARCHAR(16) NOT NULL,
					target_id VARCHAR(191) NOT NULL,
					subject_type VARCHAR(16) NOT NULL,
					subject_id VARCHAR(191) NOT NULL,
					access VARCHAR(16) NOT NULL DEFAULT 'read',
					confirm_mode VARCHAR(16) NOT NULL DEFAULT 'always',
					updated_at BIGINT NOT NULL,
					UNIQUE (target_type, target_id, subject_type, subject_id)
				)`,
			)
			.run();
	});
}

const POLICY_CACHE_MS = 15_000;
const policyCache = new WeakMap<object, { at: number; policies: AssistantToolPolicy[] }>();

export async function listAssistantToolPolicies(db: PolicyDb | undefined): Promise<AssistantToolPolicy[]> {
	if (!db) return [];
	const cached = policyCache.get(db);
	if (cached && Date.now() - cached.at < POLICY_CACHE_MS) return cached.policies;
	try {
		await ensureToolPoliciesTable(db);
		const { results } = await db
			.prepare(`SELECT id, target_type, target_id, subject_type, subject_id, access, confirm_mode, updated_at FROM ep_assistant_tool_policies ORDER BY target_type, target_id`)
			.all<{
				id: string;
				target_type: string;
				target_id: string;
				subject_type: string;
				subject_id: string;
				access: string;
				confirm_mode: string;
				updated_at: number;
			}>();
		const policies: AssistantToolPolicy[] = (results ?? []).map((r) => ({
			id: r.id,
			targetType: r.target_type as ToolPolicyTargetType,
			targetId: r.target_id,
			subjectType: r.subject_type as ToolPolicySubjectType,
			subjectId: r.subject_id,
			access: r.access as ToolPolicyAccess,
			confirmMode: (r.confirm_mode === "auto" ? "auto" : "always") as ToolConfirmMode,
			updatedAt: Number(r.updated_at),
		}));
		policyCache.set(db, { at: Date.now(), policies });
		return policies;
	} catch {
		return [];
	}
}

export async function upsertAssistantToolPolicy(
	db: PolicyDb,
	input: Omit<AssistantToolPolicy, "updatedAt">,
): Promise<AssistantToolPolicy[]> {
	await ensureToolPoliciesTable(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT id FROM ep_assistant_tool_policies WHERE target_type = ? AND target_id = ? AND subject_type = ? AND subject_id = ? LIMIT 1`)
		.bind(input.targetType, input.targetId, input.subjectType, input.subjectId)
		.first<{ id: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_assistant_tool_policies SET access = ?, confirm_mode = ?, updated_at = ? WHERE id = ?`)
			.bind(input.access, input.confirmMode, now, existing.id)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_assistant_tool_policies (id, target_type, target_id, subject_type, subject_id, access, confirm_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
			.bind(input.id, input.targetType, input.targetId, input.subjectType, input.subjectId, input.access, input.confirmMode, now)
			.run();
	}
	policyCache.delete(db);
	return listAssistantToolPolicies(db);
}

export async function deleteAssistantToolPolicy(db: PolicyDb, id: string): Promise<AssistantToolPolicy[]> {
	await ensureToolPoliciesTable(db);
	await db.prepare(`DELETE FROM ep_assistant_tool_policies WHERE id = ?`).bind(id).run();
	policyCache.delete(db);
	return listAssistantToolPolicies(db);
}
