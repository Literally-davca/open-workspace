/*
 * OpenAutomate orchestration: starting runs (with dedupe, rate limits and
 * loop prevention), pausing/resuming at approvals, trigger dispatch from
 * mail/forms, and the minute sweep for schedules, Drive files and expired
 * approvals. Everything here runs with the flow owner's permissions and is
 * safe to call from request handlers, the inbound mail pipeline and the
 * scheduled jobs; a failing flow never breaks its caller.
 */

import { newId } from "@/lib/ids";
import { sendPushContent } from "@/lib/push/server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	AUTOMATE_APPROVAL_TTL_MS,
	AUTOMATE_MAX_CHAIN_DEPTH,
	AUTOMATE_MAX_RUNS_PER_FLOW_HOUR,
	AUTOMATE_MAX_RUNS_PER_OWNER_DAY,
	boundForHistory,
	driveTriggerMatches,
	emptyContext,
	formTriggerMatches,
	mailTriggerMatches,
	parseDefinition,
	redactSecrets,
	renderParams,
	scheduleSlotKey,
	type AutomateContext,
	type AutomateDefinition,
} from "./definition";
import { executeDefinition, type StepResult } from "./engine";
import { createStepExecutor, loadOwner } from "./actions";
import {
	countRunsSince,
	decideApproval,
	ensureAutomateTables,
	getApprovalRow,
	getArtifactChain,
	getFlowRow,
	getRunRow,
	insertApproval,
	insertRun,
	listEnabledFlows,
	listExpiredApprovals,
	updateRun,
	type AutomateFlowRow,
} from "./store";


export type StartRunOptions = {
	triggerKey: string;
	trigger: Record<string, unknown>;
	/** Flows that led to this run (loop guard); empty for external triggers. */
	chain?: string[];
	/** Manual/test runs and retries may run a disabled flow; triggers may not. */
	allowDisabled?: boolean;
};

export type StartRunResult = { ok: true; runId: string; status: string } | { ok: false; runId: null; reason: string };

async function automateEnabled(env: CloudflareEnv): Promise<boolean> {
	try {
		return await isWorkspaceModuleEnabled(env.DB, "automate");
	} catch {
		return false;
	}
}

function boundTrigger(trigger: Record<string, unknown>): Record<string, unknown> {
	return boundForHistory(redactSecrets(trigger), 20_000);
}

/** Executes (or resumes) a run row and persists the outcome, approval pause included. */
async function executeRun(
	env: CloudflareEnv,
	flow: AutomateFlowRow,
	definition: AutomateDefinition,
	runId: string,
	context: AutomateContext,
	chain: string[],
	startIndex: number,
	priorResults: StepResult[],
): Promise<string> {
	const db = env.DB;
	const owner = await loadOwner(db, flow.owner_id);
	if (!owner) {
		await updateRun(db, runId, {
			status: "failed", steps: priorResults, contextJson: JSON.stringify(context),
			nextIndex: startIndex, error: "Flow owner account is disabled or deleted", finished: true,
		});
		return "failed";
	}
	const executor = createStepExecutor({ env, flow: { id: flow.id, name: flow.name }, owner, chain });
	const outcome = await executeDefinition(definition, context, executor, { startIndex, priorResults });
	const finished = outcome.status !== "waiting_approval";
	await updateRun(db, runId, {
		status: outcome.status,
		steps: outcome.stepResults,
		contextJson: JSON.stringify(boundForHistory(outcome.context, 20_000)),
		nextIndex: outcome.nextIndex,
		error: outcome.error ?? null,
		finished,
	});

	if (outcome.status === "waiting_approval" && outcome.approvalStep) {
		const step = outcome.approvalStep;
		const rendered = renderParams(step.params, outcome.context);
		let approverId = flow.owner_id;
		const approverEmail = rendered.approverEmail?.trim();
		if (approverEmail) {
			const approver = await db
				.prepare(`SELECT id FROM users WHERE lower(email) = lower(?) AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1`)
				.bind(approverEmail)
				.first<{ id: string }>()
				.catch(() => null);
			if (approver) approverId = approver.id;
		}
		const existing = await db
			.prepare(`SELECT id FROM ep_automate_approvals WHERE run_id = ? AND step_id = ? AND status = 'pending' LIMIT 1`)
			.bind(runId, step.id)
			.first<{ id: string }>()
			.catch(() => null);
		if (!existing) {
			await insertApproval(db, {
				runId,
				flowId: flow.id,
				stepId: step.id,
				approverId,
				title: rendered.title || flow.name,
				details: rendered.details ?? "",
				expiresAt: Date.now() + AUTOMATE_APPROVAL_TTL_MS,
			});
			await sendPushContent(env, [approverId], {
				title: `Approval needed: ${flow.name}`,
				body: (rendered.title || "").slice(0, 200),
				tag: `automate-approval-${runId}`,
				url: "/automate",
			}).catch(() => undefined);
		}
	}
	return outcome.status;
}

/**
 * Starts a run of one flow. Dedupe (unique trigger key), the per-flow and
 * per-owner rate limits and the chain loop guard all live here, so every
 * trigger path inherits them.
 */
export async function startFlowRun(env: CloudflareEnv, flow: AutomateFlowRow, options: StartRunOptions): Promise<StartRunResult> {
	const db = env.DB;
	if (!(await automateEnabled(env))) return { ok: false, runId: null, reason: "automate module disabled" };
	if (!flow.enabled && !options.allowDisabled) return { ok: false, runId: null, reason: "flow disabled" };
	const definition = parseDefinition(flow.definition_json);
	if (!definition) return { ok: false, runId: null, reason: "flow definition is invalid" };

	const chain = options.chain ?? [];
	if (chain.includes(flow.id)) return { ok: false, runId: null, reason: "loop guard: flow already in chain" };
	if (chain.length >= AUTOMATE_MAX_CHAIN_DEPTH) return { ok: false, runId: null, reason: "loop guard: chain too deep" };

	await ensureAutomateTables(db);
	const trigger = boundTrigger(options.trigger);
	const runId = await insertRun(db, {
		flowId: flow.id,
		ownerId: flow.owner_id,
		triggerType: definition.trigger.type,
		triggerKey: options.triggerKey,
		trigger,
		depth: chain.length,
		chain: [...chain, flow.id],
	});
	if (!runId) return { ok: false, runId: null, reason: "duplicate trigger" };

	const now = Date.now();
	const [flowRuns, ownerRuns] = await Promise.all([
		countRunsSince(db, "flow", flow.id, now - 60 * 60_000),
		countRunsSince(db, "owner", flow.owner_id, now - 24 * 60 * 60_000),
	]);
	if (flowRuns > AUTOMATE_MAX_RUNS_PER_FLOW_HOUR || ownerRuns > AUTOMATE_MAX_RUNS_PER_OWNER_DAY) {
		const error = flowRuns > AUTOMATE_MAX_RUNS_PER_FLOW_HOUR
			? `Rate limit: more than ${AUTOMATE_MAX_RUNS_PER_FLOW_HOUR} runs of this flow in an hour`
			: `Rate limit: more than ${AUTOMATE_MAX_RUNS_PER_OWNER_DAY} runs for this owner in a day`;
		await updateRun(db, runId, { status: "skipped", steps: [], contextJson: "{}", nextIndex: 0, error, finished: true });
		return { ok: true, runId, status: "skipped" };
	}

	const context = emptyContext({ id: flow.id, name: flow.name }, runId, trigger, definition.variables);
	const status = await executeRun(env, flow, definition, runId, context, [...chain, flow.id], 0, []);
	return { ok: true, runId, status };
}

/** Manual/test run from the editor; works on a disabled flow (that is the point of a test). */
export async function runFlowManually(env: CloudflareEnv, flowId: string, userId: string): Promise<StartRunResult> {
	await ensureAutomateTables(env.DB);
	const flow = await getFlowRow(env.DB, flowId);
	if (!flow || flow.owner_id !== userId) return { ok: false, runId: null, reason: "flow not found" };
	return startFlowRun(env, flow, {
		triggerKey: `manual:${newId("t")}`,
		trigger: { startedAt: new Date().toISOString(), manual: true },
		allowDisabled: true,
	});
}

/** Re-runs a finished run with its original trigger payload. */
export async function retryRun(env: CloudflareEnv, runId: string, userId: string): Promise<StartRunResult> {
	await ensureAutomateTables(env.DB);
	const run = await getRunRow(env.DB, runId);
	if (!run || run.owner_id !== userId) return { ok: false, runId: null, reason: "run not found" };
	const flow = await getFlowRow(env.DB, run.flow_id);
	if (!flow) return { ok: false, runId: null, reason: "flow not found" };
	let trigger: Record<string, unknown> = {};
	try {
		trigger = JSON.parse(run.trigger_json) as Record<string, unknown>;
	} catch {
		trigger = {};
	}
	return startFlowRun(env, flow, {
		triggerKey: `retry:${runId}:${newId("t")}`,
		trigger: { ...trigger, retriedFromRunId: runId },
		allowDisabled: true,
	});
}

/* --------------------------------------------------------------- approvals */

/**
 * Records an approval decision and resumes the paused run. Only the named
 * approver or the flow owner may decide; an expired approval resumes the run
 * as rejected.
 */
export async function decideFlowApproval(
	env: CloudflareEnv,
	approvalId: string,
	userId: string | null,
	decision: "approved" | "rejected" | "expired",
	note?: string,
): Promise<{ ok: boolean; status?: string; error?: string }> {
	const db = env.DB;
	await ensureAutomateTables(db);
	const approval = await getApprovalRow(db, approvalId);
	if (!approval) return { ok: false, error: "Approval not found" };
	const flow = await getFlowRow(db, approval.flow_id);
	if (!flow) return { ok: false, error: "Flow not found" };
	if (decision !== "expired" && userId !== approval.approver_id && userId !== flow.owner_id) {
		return { ok: false, error: "Only the approver or the flow owner can decide" };
	}
	const claimed = await decideApproval(db, approvalId, decision, userId, note?.slice(0, 1_000) ?? null);
	if (!claimed) return { ok: false, error: "Approval was already decided" };

	const run = await getRunRow(db, approval.run_id);
	if (!run || run.status !== "waiting_approval") return { ok: true, status: run?.status };
	const definition = parseDefinition(flow.definition_json);
	if (!definition) return { ok: false, error: "Flow definition is invalid" };
	let context: AutomateContext;
	try {
		context = JSON.parse(run.context_json) as AutomateContext;
	} catch {
		context = emptyContext({ id: flow.id, name: flow.name }, run.id, {}, definition.variables);
	}
	context.approvals = context.approvals ?? {};
	context.approvals[approval.step_id] = {
		decision: decision === "approved" ? "approved" : "rejected",
		decidedBy: userId ?? "system (expired)",
		note: decision === "expired" ? "Approval expired" : note,
	};
	let chain: string[] = [flow.id];
	try {
		const parsed = JSON.parse(run.chain_json) as unknown;
		if (Array.isArray(parsed)) chain = parsed.filter((item): item is string => typeof item === "string");
	} catch {
		// keep the single-flow chain
	}
	let priorResults: StepResult[] = [];
	try {
		priorResults = JSON.parse(run.steps_json) as StepResult[];
	} catch {
		priorResults = [];
	}
	const status = await executeRun(env, flow, definition, run.id, context, chain, Number(run.next_index) || 0, priorResults);
	return { ok: true, status };
}

/* ---------------------------------------------------------- trigger: mail */

export type InboundMailEvent = {
	messageId: string;
	mailboxId: string;
	ownerId: string;
	from: string;
	to: string;
	subject: string;
	snippet: string;
	body: string;
	threadId: string | null;
	/** X-OpenAutomate-Chain header of the incoming mail, when a flow sent it. */
	chainHeader?: string | null;
};

/** Fires enabled mail flows of the mailbox owner. Never throws into the mail pipeline. */
export async function dispatchMailTrigger(env: CloudflareEnv, event: InboundMailEvent): Promise<number> {
	try {
		if (!(await automateEnabled(env))) return 0;
		await ensureAutomateTables(env.DB);
		const chain = (event.chainHeader ?? "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, AUTOMATE_MAX_CHAIN_DEPTH);
		const flows = await listEnabledFlows(env.DB, "mail", event.ownerId);
		let started = 0;
		for (const flow of flows) {
			const definition = parseDefinition(flow.definition_json);
			if (!definition || !mailTriggerMatches(definition.trigger.params, event)) continue;
			const result = await startFlowRun(env, flow, {
				triggerKey: `mail:${event.messageId}`,
				trigger: {
					messageId: event.messageId,
					mailboxId: event.mailboxId,
					from: event.from,
					to: event.to,
					subject: event.subject,
					snippet: event.snippet,
					body: event.body.slice(0, 20_000),
					threadId: event.threadId,
					receivedAt: new Date().toISOString(),
				},
				chain,
			});
			if (result.runId) started += 1;
		}
		return started;
	} catch (error) {
		console.error("OpenAutomate mail trigger failed", error);
		return 0;
	}
}

/* ---------------------------------------------------------- trigger: form */

export type FormSubmissionEvent = {
	formId: string;
	formTitle: string;
	ownerId: string;
	responseId: string;
	respondentEmail: string | null;
	answers: Record<string, string | string[]>;
};

/** Fires enabled form flows of the form owner. Never throws into the submit route. */
export async function dispatchFormTrigger(env: CloudflareEnv, event: FormSubmissionEvent): Promise<number> {
	try {
		if (!(await automateEnabled(env))) return 0;
		await ensureAutomateTables(env.DB);
		const answersText = Object.entries(event.answers)
			.map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : value}`)
			.join("\n");
		const flows = await listEnabledFlows(env.DB, "form", event.ownerId);
		let started = 0;
		for (const flow of flows) {
			const definition = parseDefinition(flow.definition_json);
			if (!definition || !formTriggerMatches(definition.trigger.params, event.formId)) continue;
			const result = await startFlowRun(env, flow, {
				triggerKey: `form:${event.responseId}`,
				trigger: {
					formId: event.formId,
					formTitle: event.formTitle,
					responseId: event.responseId,
					respondentEmail: event.respondentEmail ?? "",
					answers: event.answers,
					answersText,
					submittedAt: new Date().toISOString(),
				},
			});
			if (result.runId) started += 1;
		}
		return started;
	} catch (error) {
		console.error("OpenAutomate form trigger failed", error);
		return 0;
	}
}

/* ------------------------------------------------------------------- sweep */

/**
 * The minute sweep: due schedule slots, new Drive items (polling, so files
 * created through any route — upload, WebDAV, copy, the editor — all count)
 * and expired approvals. Dedupe keys make overlapping sweeps harmless.
 */
export async function runAutomateSweep(env: CloudflareEnv, now = new Date()): Promise<{ schedules: number; drive: number; expired: number }> {
	const counts = { schedules: 0, drive: 0, expired: 0 };
	if (!(await automateEnabled(env))) return counts;
	const db = env.DB;
	await ensureAutomateTables(db);

	for (const flow of await listEnabledFlows(db, "schedule")) {
		const definition = parseDefinition(flow.definition_json);
		if (!definition) continue;
		const params = { ...definition.trigger.params };
		if (!params.timeZone) {
			const owner = await loadOwner(db, flow.owner_id);
			if (owner?.timeZone) params.timeZone = owner.timeZone;
		}
		const slot = scheduleSlotKey(params, now);
		if (!slot) continue;
		const result = await startFlowRun(env, flow, {
			triggerKey: `schedule:${slot}`,
			trigger: { scheduledFor: now.toISOString(), date: now.toISOString().slice(0, 10) },
		}).catch((error) => {
			console.error(`OpenAutomate schedule flow ${flow.id} failed`, error);
			return { ok: false, runId: null, reason: "error" } as StartRunResult;
		});
		if (result.runId) counts.schedules += 1;
	}

	const driveFlows = await listEnabledFlows(db, "drive");
	if (driveFlows.length) {
		// Items from the last 15 minutes; the (flow, item) dedupe key means a
		// wider window only costs a few refused inserts after downtime.
		const sinceSeconds = Math.floor(now.getTime() / 1000) - 15 * 60;
		const ownerIds = [...new Set(driveFlows.map((flow) => flow.owner_id))];
		for (const ownerId of ownerIds) {
			const { results } = await db
				.prepare(
					`SELECT id, parent_id, kind, name, size, content_type, created_at FROM drive_items
					 WHERE owner_id = ? AND trashed_at IS NULL AND upload_id IS NULL AND created_at >= ?
					 ORDER BY created_at ASC LIMIT 200`,
				)
				.bind(ownerId, sinceSeconds)
				.all<{ id: string; parent_id: string | null; kind: string; name: string; size: number; content_type: string; created_at: number }>()
				.catch(() => ({ results: [] as never[] }));
			for (const item of results ?? []) {
				const chain = await getArtifactChain(db, "drive_item", item.id);
				for (const flow of driveFlows.filter((candidate) => candidate.owner_id === ownerId)) {
					const definition = parseDefinition(flow.definition_json);
					if (!definition) continue;
					if (!driveTriggerMatches(definition.trigger.params, { name: item.name, kind: item.kind, parentId: item.parent_id })) continue;
					// A flow never triggers on its own output; a cycle of flows
					// is cut by the chain the artifact carries.
					if (chain?.includes(flow.id)) continue;
					const result = await startFlowRun(env, flow, {
						triggerKey: `drive:${item.id}`,
						trigger: {
							itemId: item.id,
							name: item.name,
							kind: item.kind,
							parentId: item.parent_id ?? "",
							size: Number(item.size ?? 0),
							contentType: item.content_type,
							createdAt: new Date(Number(item.created_at) * 1000).toISOString(),
						},
						chain: chain ?? [],
					}).catch((error) => {
						console.error(`OpenAutomate drive flow ${flow.id} failed`, error);
						return { ok: false, runId: null, reason: "error" } as StartRunResult;
					});
					if (result.runId) counts.drive += 1;
				}
			}
		}
	}

	for (const approval of await listExpiredApprovals(db, now.getTime())) {
		const result = await decideFlowApproval(env, approval.id, null, "expired").catch(() => ({ ok: false }));
		if (result.ok) counts.expired += 1;
	}

	return counts;
}

/* ----------------------------------------------------------------- webhook */

export function generateWebhookToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashWebhookToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two hex digests. */
export function timingSafeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
	return diff === 0;
}
