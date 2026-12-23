/*
 * OpenAutomate persistence: flows, read-only shares, runs, approvals and the
 * artifact ledger used for loop prevention. Tables are created by migration
 * (0127 / pg+mysql 0051); `ensureAutomateTables` mirrors the DDL with
 * CREATE TABLE IF NOT EXISTS like the other ep_* modules, so a database that
 * has not migrated yet still works. Raw SQL with ? placeholders runs on
 * SQLite, PostgreSQL and MySQL through the D1-shaped DB binding.
 */

import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";
import { parseDefinition, type AutomateDefinition } from "./definition";
import { AUTOMATE_EVENTS_DDL } from "./events";
import type { RunStatus, StepResult } from "./engine";

type Db = CloudflareEnv["DB"];

export type AutomateFlowRow = {
	id: string;
	owner_id: string;
	name: string;
	description: string;
	enabled: number;
	definition_json: string;
	trigger_type: string;
	webhook_token_hash: string | null;
	last_run_at: number | null;
	created_at: number;
	updated_at: number;
};

export type AutomateRunRow = {
	id: string;
	flow_id: string;
	owner_id: string;
	status: string;
	trigger_type: string;
	trigger_key: string;
	trigger_json: string;
	context_json: string;
	steps_json: string;
	next_index: number;
	depth: number;
	chain_json: string;
	error: string | null;
	started_at: number;
	finished_at: number | null;
	created_at: number;
};

export type AutomateApprovalRow = {
	id: string;
	run_id: string;
	flow_id: string;
	step_id: string;
	approver_id: string;
	title: string;
	details: string;
	status: string;
	decided_by: string | null;
	decided_at: number | null;
	note: string | null;
	expires_at: number;
	created_at: number;
};

export async function ensureAutomateTables(db: Db): Promise<void> {
	// MySQL TEXT caps at 64 KB and cannot be a key; ids are VARCHAR everywhere
	// (valid on all three dialects) and JSON columns widen on MySQL only.
	const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_automate_flows (
			id VARCHAR(191) PRIMARY KEY,
			owner_id VARCHAR(191) NOT NULL,
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			enabled INTEGER NOT NULL DEFAULT 0,
			definition_json ${json} NOT NULL,
			trigger_type VARCHAR(32) NOT NULL DEFAULT 'manual',
			webhook_token_hash VARCHAR(128),
			last_run_at BIGINT,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS ep_automate_flow_shares (
			flow_id VARCHAR(191) NOT NULL,
			user_id VARCHAR(191) NOT NULL,
			role VARCHAR(16) NOT NULL DEFAULT 'view',
			created_at BIGINT NOT NULL,
			PRIMARY KEY (flow_id, user_id)
		)`,
		`CREATE TABLE IF NOT EXISTS ep_automate_runs (
			id VARCHAR(191) PRIMARY KEY,
			flow_id VARCHAR(191) NOT NULL,
			owner_id VARCHAR(191) NOT NULL,
			status VARCHAR(32) NOT NULL DEFAULT 'running',
			trigger_type VARCHAR(32) NOT NULL,
			trigger_key VARCHAR(191) NOT NULL,
			trigger_json ${json} NOT NULL DEFAULT '{}',
			context_json ${json} NOT NULL DEFAULT '{}',
			steps_json ${json} NOT NULL DEFAULT '[]',
			next_index INTEGER NOT NULL DEFAULT 0,
			depth INTEGER NOT NULL DEFAULT 0,
			chain_json ${json} NOT NULL DEFAULT '[]',
			error TEXT,
			started_at BIGINT NOT NULL,
			finished_at BIGINT,
			created_at BIGINT NOT NULL,
			UNIQUE (flow_id, trigger_key)
		)`,
		`CREATE TABLE IF NOT EXISTS ep_automate_approvals (
			id VARCHAR(191) PRIMARY KEY,
			run_id VARCHAR(191) NOT NULL,
			flow_id VARCHAR(191) NOT NULL,
			step_id VARCHAR(191) NOT NULL,
			approver_id VARCHAR(191) NOT NULL,
			title TEXT NOT NULL,
			details ${json} NOT NULL DEFAULT '',
			status VARCHAR(16) NOT NULL DEFAULT 'pending',
			decided_by VARCHAR(191),
			decided_at BIGINT,
			note TEXT,
			expires_at BIGINT NOT NULL,
			created_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS ep_automate_artifacts (
			kind VARCHAR(32) NOT NULL,
			ref_id VARCHAR(191) NOT NULL,
			flow_id VARCHAR(191) NOT NULL,
			chain_json ${json} NOT NULL DEFAULT '[]',
			created_at BIGINT NOT NULL,
			PRIMARY KEY (kind, ref_id)
		)`,
	];
	statements.push(AUTOMATE_EVENTS_DDL(json));
	for (const statement of statements) await db.prepare(statement).run();
	// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
	// later boots is expected there and ignored.
	await db
		.prepare("CREATE INDEX ep_automate_events_pending_idx ON ep_automate_events (processed_at, created_at)")
		.run()
		.catch(() => undefined);
}

/* ------------------------------------------------------------------- flows */

export type AutomateFlow = {
	id: string;
	ownerId: string;
	name: string;
	description: string;
	enabled: boolean;
	definition: AutomateDefinition | null;
	triggerType: string;
	hasWebhookToken: boolean;
	lastRunAt: number | null;
	createdAt: number;
	updatedAt: number;
	sharedViewerIds: string[];
};

export function serializeFlow(row: AutomateFlowRow, sharedViewerIds: string[] = [], redact = false): AutomateFlow {
	const definition = parseDefinition(row.definition_json);
	return {
		id: row.id,
		ownerId: row.owner_id,
		name: row.name,
		description: row.description ?? "",
		enabled: Boolean(row.enabled),
		// A shared read-only viewer sees the shape of the flow, not the owner's
		// variable values or step parameters (which may hold secrets).
		definition: redact && definition
			? {
					...definition,
					trigger: { ...definition.trigger, params: {} },
					steps: definition.steps.map((step) => ({ ...step, params: {} })),
					variables: {},
				}
			: definition,
		triggerType: row.trigger_type,
		hasWebhookToken: Boolean(row.webhook_token_hash),
		lastRunAt: row.last_run_at ? Number(row.last_run_at) : null,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
		sharedViewerIds,
	};
}

export async function getFlowRow(db: Db, flowId: string): Promise<AutomateFlowRow | null> {
	return db.prepare(`SELECT * FROM ep_automate_flows WHERE id = ? LIMIT 1`).bind(flowId).first<AutomateFlowRow>();
}

export async function listSharedViewerIds(db: Db, flowId: string): Promise<string[]> {
	const { results } = await db
		.prepare(`SELECT user_id FROM ep_automate_flow_shares WHERE flow_id = ? ORDER BY created_at ASC LIMIT 100`)
		.bind(flowId)
		.all<{ user_id: string }>();
	return (results ?? []).map((row) => row.user_id);
}

/** Flows the user owns plus flows shared with them read-only. */
export async function listFlowsForUser(db: Db, userId: string): Promise<AutomateFlow[]> {
	const { results } = await db
		.prepare(
			`SELECT f.* FROM ep_automate_flows f
			 WHERE f.owner_id = ? OR EXISTS (SELECT 1 FROM ep_automate_flow_shares s WHERE s.flow_id = f.id AND s.user_id = ?)
			 ORDER BY f.updated_at DESC LIMIT 200`,
		)
		.bind(userId, userId)
		.all<AutomateFlowRow>();
	const flows: AutomateFlow[] = [];
	for (const row of results ?? []) {
		flows.push(serializeFlow(row, row.owner_id === userId ? await listSharedViewerIds(db, row.id) : [], row.owner_id !== userId));
	}
	return flows;
}

/** Enabled flows of one trigger type, for trigger dispatch and sweeps. */
export async function listEnabledFlows(db: Db, triggerType: string, ownerId?: string): Promise<AutomateFlowRow[]> {
	const sql = ownerId
		? `SELECT * FROM ep_automate_flows WHERE enabled = 1 AND trigger_type = ? AND owner_id = ? ORDER BY created_at ASC LIMIT 500`
		: `SELECT * FROM ep_automate_flows WHERE enabled = 1 AND trigger_type = ? ORDER BY created_at ASC LIMIT 500`;
	const statement = db.prepare(sql);
	const { results } = await (ownerId ? statement.bind(triggerType, ownerId) : statement.bind(triggerType)).all<AutomateFlowRow>();
	return results ?? [];
}

export async function countFlowsForOwner(db: Db, ownerId: string): Promise<number> {
	const row = await db
		.prepare(`SELECT COUNT(*) AS total FROM ep_automate_flows WHERE owner_id = ?`)
		.bind(ownerId)
		.first<{ total: number }>();
	return Number(row?.total ?? 0);
}

export async function insertFlow(
	db: Db,
	input: { ownerId: string; name: string; description: string; enabled: boolean; definition: AutomateDefinition },
): Promise<string> {
	const id = newId("flow");
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO ep_automate_flows (id, owner_id, name, description, enabled, definition_json, trigger_type, webhook_token_hash, last_run_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
		)
		.bind(id, input.ownerId, input.name, input.description, input.enabled ? 1 : 0, JSON.stringify(input.definition), input.definition.trigger.type, now, now)
		.run();
	return id;
}

export async function updateFlow(
	db: Db,
	flowId: string,
	input: { name?: string; description?: string; enabled?: boolean; definition?: AutomateDefinition; webhookTokenHash?: string | null },
): Promise<void> {
	const existing = await getFlowRow(db, flowId);
	if (!existing) return;
	await db
		.prepare(
			`UPDATE ep_automate_flows SET name = ?, description = ?, enabled = ?, definition_json = ?, trigger_type = ?, webhook_token_hash = ?, updated_at = ? WHERE id = ?`,
		)
		.bind(
			input.name ?? existing.name,
			input.description ?? existing.description,
			input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled,
			input.definition ? JSON.stringify(input.definition) : existing.definition_json,
			input.definition ? input.definition.trigger.type : existing.trigger_type,
			input.webhookTokenHash !== undefined ? input.webhookTokenHash : existing.webhook_token_hash,
			Date.now(),
			flowId,
		)
		.run();
}

export async function deleteFlow(db: Db, flowId: string): Promise<void> {
	await db.prepare(`DELETE FROM ep_automate_approvals WHERE flow_id = ?`).bind(flowId).run();
	await db.prepare(`DELETE FROM ep_automate_runs WHERE flow_id = ?`).bind(flowId).run();
	await db.prepare(`DELETE FROM ep_automate_flow_shares WHERE flow_id = ?`).bind(flowId).run();
	await db.prepare(`DELETE FROM ep_automate_flows WHERE id = ?`).bind(flowId).run();
}

export async function setFlowShares(db: Db, flowId: string, userIds: string[]): Promise<void> {
	await db.prepare(`DELETE FROM ep_automate_flow_shares WHERE flow_id = ?`).bind(flowId).run();
	const now = Date.now();
	for (const userId of [...new Set(userIds)].slice(0, 50)) {
		await db
			.prepare(`INSERT INTO ep_automate_flow_shares (flow_id, user_id, role, created_at) VALUES (?, ?, 'view', ?)`)
			.bind(flowId, userId, now)
			.run()
			.catch(() => undefined);
	}
}

/* -------------------------------------------------------------------- runs */

export type AutomateRun = {
	id: string;
	flowId: string;
	ownerId: string;
	status: RunStatus | string;
	triggerType: string;
	trigger: Record<string, unknown>;
	steps: StepResult[];
	error: string | null;
	startedAt: number;
	finishedAt: number | null;
	durationMs: number | null;
};

function parseJson<T>(raw: string, fallback: T): T {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function serializeRun(row: AutomateRunRow, redact = false): AutomateRun {
	const startedAt = Number(row.started_at);
	const finishedAt = row.finished_at ? Number(row.finished_at) : null;
	return {
		id: row.id,
		flowId: row.flow_id,
		ownerId: row.owner_id,
		status: row.status,
		triggerType: row.trigger_type,
		// Shared viewers get run status/timing only, not trigger payloads or
		// rendered step inputs/outputs.
		trigger: redact ? {} : parseJson<Record<string, unknown>>(row.trigger_json, {}),
		steps: redact
			? parseJson<StepResult[]>(row.steps_json, []).map((step) => ({ ...step, input: {}, output: undefined, note: undefined }))
			: parseJson<StepResult[]>(row.steps_json, []),
		error: row.error,
		startedAt,
		finishedAt,
		durationMs: finishedAt ? Math.max(0, finishedAt - startedAt) : null,
	};
}

export async function getRunRow(db: Db, runId: string): Promise<AutomateRunRow | null> {
	return db.prepare(`SELECT * FROM ep_automate_runs WHERE id = ? LIMIT 1`).bind(runId).first<AutomateRunRow>();
}

export async function listRuns(db: Db, flowId: string, limit = 50, redact = false): Promise<AutomateRun[]> {
	const { results } = await db
		.prepare(`SELECT * FROM ep_automate_runs WHERE flow_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`)
		.bind(flowId, Math.min(Math.max(limit, 1), 200))
		.all<AutomateRunRow>();
	return (results ?? []).map((row) => serializeRun(row, redact));
}

/**
 * Inserts a run under the (flow_id, trigger_key) unique index. Returns the
 * run id, or null when this trigger slot already fired — the dedupe that
 * makes sweeps and redelivered events safe.
 */
export async function insertRun(
	db: Db,
	input: {
		flowId: string;
		ownerId: string;
		triggerType: string;
		triggerKey: string;
		trigger: Record<string, unknown>;
		depth: number;
		chain: string[];
	},
): Promise<string | null> {
	const id = newId("run");
	const now = Date.now();
	try {
		await db
			.prepare(
				`INSERT INTO ep_automate_runs (id, flow_id, owner_id, status, trigger_type, trigger_key, trigger_json, context_json, steps_json, next_index, depth, chain_json, error, started_at, finished_at, created_at)
				 VALUES (?, ?, ?, 'running', ?, ?, ?, '{}', '[]', 0, ?, ?, NULL, ?, NULL, ?)`,
			)
			.bind(id, input.flowId, input.ownerId, input.triggerType, input.triggerKey.slice(0, 191), JSON.stringify(input.trigger), input.depth, JSON.stringify(input.chain), now, now)
			.run();
	} catch (error) {
		if (/unique|duplicate/i.test(error instanceof Error ? error.message : String(error))) return null;
		throw error;
	}
	await db.prepare(`UPDATE ep_automate_flows SET last_run_at = ? WHERE id = ?`).bind(now, input.flowId).run().catch(() => undefined);
	return id;
}

export async function updateRun(
	db: Db,
	runId: string,
	input: {
		status: string;
		steps: StepResult[];
		contextJson: string;
		nextIndex: number;
		error?: string | null;
		finished: boolean;
	},
): Promise<void> {
	await db
		.prepare(
			`UPDATE ep_automate_runs SET status = ?, steps_json = ?, context_json = ?, next_index = ?, error = ?, finished_at = ? WHERE id = ?`,
		)
		.bind(input.status, JSON.stringify(input.steps), input.contextJson, input.nextIndex, input.error ?? null, input.finished ? Date.now() : null, runId)
		.run();
}

/** Run-rate guard: counts recent runs for the loop/limit checks. */
export async function countRunsSince(db: Db, where: "flow" | "owner", id: string, sinceMs: number): Promise<number> {
	const column = where === "flow" ? "flow_id" : "owner_id";
	const row = await db
		.prepare(`SELECT COUNT(*) AS total FROM ep_automate_runs WHERE ${column} = ? AND started_at >= ?`)
		.bind(id, sinceMs)
		.first<{ total: number }>();
	return Number(row?.total ?? 0);
}

/* --------------------------------------------------------------- approvals */

export async function insertApproval(
	db: Db,
	input: { runId: string; flowId: string; stepId: string; approverId: string; title: string; details: string; expiresAt: number },
): Promise<string> {
	const id = newId("appr");
	await db
		.prepare(
			`INSERT INTO ep_automate_approvals (id, run_id, flow_id, step_id, approver_id, title, details, status, decided_by, decided_at, note, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?)`,
		)
		.bind(id, input.runId, input.flowId, input.stepId, input.approverId, input.title.slice(0, 300), input.details.slice(0, 4_000), input.expiresAt, Date.now())
		.run();
	return id;
}

export async function getApprovalRow(db: Db, approvalId: string): Promise<AutomateApprovalRow | null> {
	return db.prepare(`SELECT * FROM ep_automate_approvals WHERE id = ? LIMIT 1`).bind(approvalId).first<AutomateApprovalRow>();
}

/** Pending approvals for the user as approver, plus their own flows' approvals. */
export async function listPendingApprovals(db: Db, userId: string): Promise<(AutomateApprovalRow & { flow_name: string })[]> {
	const { results } = await db
		.prepare(
			`SELECT a.*, f.name AS flow_name FROM ep_automate_approvals a
			 JOIN ep_automate_flows f ON f.id = a.flow_id
			 WHERE a.status = 'pending' AND (a.approver_id = ? OR f.owner_id = ?)
			 ORDER BY a.created_at DESC LIMIT 100`,
		)
		.bind(userId, userId)
		.all<AutomateApprovalRow & { flow_name: string }>();
	return results ?? [];
}

/** Claims a pending approval for a decision; false when already decided/expired. */
export async function decideApproval(
	db: Db,
	approvalId: string,
	decision: "approved" | "rejected" | "expired",
	decidedBy: string | null,
	note: string | null,
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE ep_automate_approvals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'`,
		)
		.bind(decision, decidedBy, Date.now(), note, approvalId)
		.run();
	return Number((result as { meta?: { changes?: number } })?.meta?.changes ?? 0) > 0;
}

export async function listExpiredApprovals(db: Db, now: number): Promise<AutomateApprovalRow[]> {
	const { results } = await db
		.prepare(`SELECT * FROM ep_automate_approvals WHERE status = 'pending' AND expires_at <= ? ORDER BY expires_at ASC LIMIT 100`)
		.bind(now)
		.all<AutomateApprovalRow>();
	return results ?? [];
}

/* --------------------------------------------------------------- artifacts */

/**
 * Records something a flow created (a Drive item) with the chain of flows
 * that led to it, so a later trigger sweep can refuse to let a flow trigger
 * itself (or a cycle of flows trigger each other) through its own output.
 */
export async function recordArtifact(db: Db, kind: string, refId: string, flowId: string, chain: string[]): Promise<void> {
	// Upsert by delete+insert (dialect-neutral): a flow that updates a record
	// it created earlier must refresh the chain, or the event its update
	// emits would carry the stale chain and could re-trigger the flow.
	await db
		.prepare("DELETE FROM ep_automate_artifacts WHERE kind = ? AND ref_id = ?")
		.bind(kind, refId)
		.run()
		.catch(() => undefined);
	await db
		.prepare(`INSERT INTO ep_automate_artifacts (kind, ref_id, flow_id, chain_json, created_at) VALUES (?, ?, ?, ?, ?)`)
		.bind(kind, refId, flowId, JSON.stringify(chain), Date.now())
		.run()
		.catch(() => undefined);
}

export async function getArtifactChain(db: Db, kind: string, refId: string): Promise<string[] | null> {
	const row = await db
		.prepare(`SELECT chain_json FROM ep_automate_artifacts WHERE kind = ? AND ref_id = ? LIMIT 1`)
		.bind(kind, refId)
		.first<{ chain_json: string }>()
		.catch(() => null);
	if (!row) return null;
	const chain = parseJson<unknown>(row.chain_json, []);
	return Array.isArray(chain) ? chain.filter((item): item is string => typeof item === "string") : [];
}

/** Resolves share emails to workspace users (never the owner) and stores them read-only. */
export async function setFlowSharesByEmail(db: Db, flowId: string, ownerId: string, sharedWithEmails: unknown): Promise<void> {
	if (!Array.isArray(sharedWithEmails)) return;
	const emails = sharedWithEmails
		.filter((item): item is string => typeof item === "string")
		.map((item) => item.trim().toLowerCase())
		.filter(Boolean)
		.slice(0, 50);
	const userIds: string[] = [];
	for (const email of emails) {
		const row = await db
			.prepare(`SELECT id FROM users WHERE lower(email) = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1`)
			.bind(email)
			.first<{ id: string }>()
			.catch(() => null);
		if (row && row.id !== ownerId) userIds.push(row.id);
	}
	await setFlowShares(db, flowId, userIds);
}

/* ------------------------------------------------------- module event outbox */

export type AutomateEventRow = {
	id: string;
	trigger_type: string;
	event: string;
	dedupe_key: string;
	payload_json: string;
	artifact_kind: string;
	artifact_ref_id: string;
	created_at: number;
};

/** Oldest unprocessed module events first; the sweep bounds the batch. */
export async function listPendingAutomateEvents(db: Db, limit = 200): Promise<AutomateEventRow[]> {
	const { results } = await db
		.prepare(
			`SELECT * FROM ep_automate_events WHERE processed_at IS NULL
			 ORDER BY created_at ASC, id ASC LIMIT ?`,
		)
		.bind(Math.min(Math.max(limit, 1), 500))
		.all<AutomateEventRow>()
		.catch(() => ({ results: [] as AutomateEventRow[] }));
	return results ?? [];
}

export async function markAutomateEventProcessed(db: Db, id: string): Promise<void> {
	await db
		.prepare("UPDATE ep_automate_events SET processed_at = ? WHERE id = ?")
		.bind(Date.now(), id)
		.run()
		.catch(() => undefined);
}

/** Processed (and long-stale) outbox rows are housekeeping, not history. */
export async function pruneAutomateEvents(db: Db, beforeMs: number): Promise<void> {
	await db
		.prepare("DELETE FROM ep_automate_events WHERE created_at < ?")
		.bind(beforeMs)
		.run()
		.catch(() => undefined);
}
