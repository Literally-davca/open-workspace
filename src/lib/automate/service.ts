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
import { isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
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
	moduleEventTriggerMatches,
	parseDefinition,
	redactSecrets,
	renderParams,
	scheduleSlotKey,
	TRIGGER_MODULE_REQUIREMENT,
	type AutomateContext,
	type AutomateDefinition,
} from "./definition";
import { executeDefinition, type StepResult } from "./engine";
import { createStepExecutor, loadOwner, ownerHasModuleAccess } from "./actions";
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
	listPendingAutomateEvents,
	markAutomateEventProcessed,
	pruneAutomateEvents,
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

	// Trigger permission enforcement (plan phase 4): a flow whose trigger
	// reads another module only runs while that module is enabled and the
	// owner still holds read access to it — revoking the grant stops the
	// flow even though it stays enabled. Manual test runs are not exempt:
	// they execute the same steps.
	const triggerRequirement = TRIGGER_MODULE_REQUIREMENT[definition.trigger.type];
	if (triggerRequirement) {
		const moduleId = triggerRequirement.moduleId as WorkspaceModuleId;
		if (!(await isWorkspaceModuleEnabled(db, moduleId).catch(() => false))) {
			return { ok: false, runId: null, reason: `${moduleId} module disabled` };
		}
		const owner = await loadOwner(db, flow.owner_id);
		if (!owner || !(await ownerHasModuleAccess(env, owner, moduleId, triggerRequirement.level))) {
			return { ok: false, runId: null, reason: `flow owner lacks ${triggerRequirement.level} access to ${moduleId}` };
		}
	}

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


/* ------------------------------------------------- trigger: module events */

/**
 * Drains the module-event outbox (ep_automate_events): CRM/Warehouse/Tables/
 * Accounting service hooks append events there, this dispatch — called from
 * the minute sweep — starts matching enabled flows. Dedupe keys, rate
 * limits, trigger permissions and the artifact loop guard all apply through
 * startFlowRun, exactly like the mail/form/drive triggers. A flow never
 * receives an event from before it was created, and events older than a day
 * are dropped instead of fired late after long downtime.
 */
export async function dispatchModuleEvents(env: CloudflareEnv, now = new Date()): Promise<number> {
	let started = 0;
	try {
		if (!(await automateEnabled(env))) return 0;
		const db = env.DB;
		await ensureAutomateTables(db);
		const events = await listPendingAutomateEvents(db, 200);
		const flowsByType = new Map<string, AutomateFlowRow[]>();
		for (const event of events) {
			try {
				if (Number(event.created_at) < now.getTime() - 24 * 60 * 60_000) continue;
				let flows = flowsByType.get(event.trigger_type);
				if (!flows) {
					flows = await listEnabledFlows(db, event.trigger_type);
					flowsByType.set(event.trigger_type, flows);
				}
				if (!flows.length) continue;
				let payload: Record<string, unknown> = {};
				try {
					const parsed = JSON.parse(event.payload_json) as unknown;
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
				} catch {
					payload = {};
				}
				const tableId = typeof payload.tableId === "string" ? payload.tableId : undefined;
				const chain = event.artifact_kind && event.artifact_ref_id
					? (await getArtifactChain(db, event.artifact_kind, event.artifact_ref_id)) ?? []
					: [];
				for (const flow of flows) {
					if (Number(flow.created_at) > Number(event.created_at)) continue;
					const definition = parseDefinition(flow.definition_json);
					if (!definition) continue;
					if (!moduleEventTriggerMatches(definition.trigger.params, { event: event.event, tableId })) continue;
					if (chain.includes(flow.id)) continue;
					const result = await startFlowRun(env, flow, {
						triggerKey: event.dedupe_key,
						trigger: { ...payload, event: event.event },
						chain,
					}).catch((error) => {
						console.error(`OpenAutomate module-event flow ${flow.id} failed`, error);
						return { ok: false, runId: null, reason: "error" } as StartRunResult;
					});
					if (result.runId) started += 1;
				}
			} finally {
				await markAutomateEventProcessed(db, event.id);
			}
		}
		await pruneAutomateEvents(db, now.getTime() - 7 * 24 * 60 * 60_000);
	} catch (error) {
		console.error("OpenAutomate module-event dispatch failed", error);
	}
	return started;
}

/**
 * Time-based module events have no write to hook: stock sitting below its
 * minimum, batches approaching expiry and invoices past due are evaluated
 * by the sweep, at most once per flow per day (the dedupe key carries the
 * date), and only when an enabled flow actually listens for them.
 */
async function dispatchTimedModuleEvents(env: CloudflareEnv, now: Date): Promise<number> {
	const db = env.DB;
	const today = now.toISOString().slice(0, 10);
	let started = 0;
	const fire = async (
		triggerType: "warehouse_event" | "accounting_event",
		event: string,
		dedupeKey: string,
		payload: Record<string, unknown>,
	) => {
		for (const flow of await listEnabledFlows(db, triggerType)) {
			const definition = parseDefinition(flow.definition_json);
			if (!definition || !moduleEventTriggerMatches(definition.trigger.params, { event })) continue;
			const result = await startFlowRun(env, flow, {
				triggerKey: dedupeKey,
				trigger: { ...payload, event },
			}).catch(() => ({ ok: false, runId: null, reason: "error" }) as StartRunResult);
			if (result.runId) started += 1;
		}
	};

	const warehouseFlows = await listEnabledFlows(db, "warehouse_event").catch(() => []);
	const wantsWarehouse = (event: string) => warehouseFlows.some((flow) => {
		const definition = parseDefinition(flow.definition_json);
		return definition ? moduleEventTriggerMatches(definition.trigger.params, { event }) : false;
	});
	if (wantsWarehouse("low_stock")) {
		const { results } = await db
			.prepare(
				`SELECT i.id, i.sku, i.name, i.min_stock_milli, COALESCE(SUM(s.qty_milli), 0) AS total_milli
				 FROM ep_warehouse_items i LEFT JOIN ep_warehouse_stock s ON s.item_id = i.id
				 WHERE i.archived = 0 AND i.min_stock_milli > 0
				 GROUP BY i.id, i.sku, i.name, i.min_stock_milli
				 HAVING COALESCE(SUM(s.qty_milli), 0) <= i.min_stock_milli
				 LIMIT 200`,
			)
			.all<{ id: string; sku: string; name: string; min_stock_milli: number; total_milli: number }>()
			.catch(() => ({ results: [] as { id: string; sku: string; name: string; min_stock_milli: number; total_milli: number }[] }));
		for (const item of results ?? []) {
			await fire("warehouse_event", "low_stock", `warehouse:low_stock:${item.id}:${today}`, {
				itemId: item.id, sku: item.sku, itemName: item.name, warehouseId: "", warehouseCode: "",
				qty: String(Number(item.total_milli) / 1000), qtyMilli: Number(item.total_milli),
				minStockMilli: Number(item.min_stock_milli), batch: "", expiryDate: "",
			});
		}
	}
	if (wantsWarehouse("expiry_soon")) {
		const horizon = new Date(now.getTime() + 14 * 86_400_000).toISOString().slice(0, 10);
		const { results } = await db
			.prepare(
				`SELECT s.item_id, s.warehouse_id, s.batch, s.expiry_date, s.qty_milli, i.sku, i.name AS item_name, w.code AS warehouse_code
				 FROM ep_warehouse_stock s
				 JOIN ep_warehouse_items i ON i.id = s.item_id
				 JOIN ep_warehouse_warehouses w ON w.id = s.warehouse_id
				 WHERE s.qty_milli > 0 AND s.expiry_date <> '' AND s.expiry_date >= ? AND s.expiry_date <= ?
				 ORDER BY s.expiry_date ASC LIMIT 200`,
			)
			.bind(today, horizon)
			.all<{ item_id: string; warehouse_id: string; batch: string; expiry_date: string; qty_milli: number; sku: string; item_name: string; warehouse_code: string }>()
			.catch(() => ({ results: [] as { item_id: string; warehouse_id: string; batch: string; expiry_date: string; qty_milli: number; sku: string; item_name: string; warehouse_code: string }[] }));
		for (const row of results ?? []) {
			await fire(
				"warehouse_event", "expiry_soon",
				`warehouse:expiry_soon:${row.item_id}:${row.warehouse_id}:${row.batch}:${row.expiry_date}:${today}`,
				{
					itemId: row.item_id, sku: row.sku, itemName: row.item_name,
					warehouseId: row.warehouse_id, warehouseCode: row.warehouse_code,
					qty: String(Number(row.qty_milli) / 1000), qtyMilli: Number(row.qty_milli),
					batch: row.batch, expiryDate: row.expiry_date,
				},
			);
		}
	}

	const accountingFlows = await listEnabledFlows(db, "accounting_event").catch(() => []);
	const wantsOverdue = accountingFlows.some((flow) => {
		const definition = parseDefinition(flow.definition_json);
		return definition ? moduleEventTriggerMatches(definition.trigger.params, { event: "invoice_overdue" }) : false;
	});
	if (wantsOverdue) {
		const { results } = await db
			.prepare(
				`SELECT id, number, status, direction, total_minor, currency, due_date, partner_json
				 FROM ep_accounting_invoices
				 WHERE status = 'issued' AND due_date < ? AND paid_minor < total_minor
				 ORDER BY due_date ASC LIMIT 200`,
			)
			.bind(today)
			.all<{ id: string; number: string | null; status: string; direction: string; total_minor: number; currency: string; due_date: string; partner_json: string }>()
			.catch(() => ({ results: [] as { id: string; number: string | null; status: string; direction: string; total_minor: number; currency: string; due_date: string; partner_json: string }[] }));
		for (const invoice of results ?? []) {
			let partnerName = "";
			try {
				partnerName = String((JSON.parse(invoice.partner_json) as { name?: unknown }).name ?? "");
			} catch {
				partnerName = "";
			}
			await fire("accounting_event", "invoice_overdue", `accounting:invoice_overdue:${invoice.id}:${today}`, {
				invoiceId: invoice.id, number: invoice.number ?? "", status: invoice.status,
				direction: invoice.direction, totalMinor: Number(invoice.total_minor),
				currency: invoice.currency, dueDate: invoice.due_date, partnerName,
			});
		}
	}
	return started;
}

/* ------------------------------------------------------------------- sweep */

/**
 * The minute sweep: due schedule slots, new Drive items (polling, so files
 * created through any route — upload, WebDAV, copy, the editor — all count)
 * and expired approvals. Dedupe keys make overlapping sweeps harmless.
 */
export async function runAutomateSweep(env: CloudflareEnv, now = new Date()): Promise<{ schedules: number; drive: number; expired: number; moduleEvents: number }> {
	const counts = { schedules: 0, drive: 0, expired: 0, moduleEvents: 0 };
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

	counts.moduleEvents += await dispatchModuleEvents(env, now).catch(() => 0);
	counts.moduleEvents += await dispatchTimedModuleEvents(env, now).catch((error) => {
		console.error("OpenAutomate timed module events failed", error);
		return 0;
	});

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
