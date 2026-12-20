/*
 * OpenGuard persistence. Tables are created lazily with CREATE TABLE IF NOT
 * EXISTS like the other ep_* modules (ep_sign_*), so no migration has to
 * land before the module can be switched on; the integration patch may add
 * numbered migrations mirroring this DDL. Raw SQL with ? placeholders runs
 * on SQLite, PostgreSQL and MySQL through the D1-shaped DB binding.
 * Timestamps are epoch milliseconds (BIGINT). Incidents store masked
 * findings only — never the raw sensitive value.
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";
import type { GuardAction, GuardDetector, GuardFinding, GuardScope } from "./core";

type Db = CloudflareEnv["DB"];

export type GuardRuleRow = {
	id: string;
	name: string;
	enabled: number;
	scope: string;
	action: string;
	detectors_json: string;
	min_count: number;
	created_by: string;
	created_at: number;
	updated_at: number;
};

export type GuardIncidentRow = {
	id: string;
	rule_id: string | null;
	rule_name: string;
	scope: string;
	action: string;
	/** open | quarantined | resolved */
	status: string;
	actor_id: string;
	actor_email: string;
	source_ref: string;
	findings_json: string;
	finding_count: number;
	/** scanned | ocr:<provider> | text-layer | skipped-no-ocr | skipped-unsupported */
	ocr_status: string;
	created_at: number;
	resolved_at: number | null;
	resolved_by: string | null;
	resolution_note: string;
};

export async function ensureGuardTables(db: Db): Promise<void> {
	await ensureOnce(db, "ep_guard", async () => {
		// MySQL TEXT caps at 64 KB; findings JSON can exceed it, so JSON
		// columns widen on MySQL only (same rule as ep_sign_*).
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_guard_rules (
				id VARCHAR(191) PRIMARY KEY,
				name TEXT NOT NULL,
				enabled INTEGER NOT NULL DEFAULT 1,
				scope VARCHAR(16) NOT NULL DEFAULT 'all',
				action VARCHAR(16) NOT NULL DEFAULT 'monitor',
				detectors_json ${json} NOT NULL,
				min_count INTEGER NOT NULL DEFAULT 1,
				created_by VARCHAR(191) NOT NULL DEFAULT '',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_guard_incidents (
				id VARCHAR(191) PRIMARY KEY,
				rule_id VARCHAR(191),
				rule_name TEXT NOT NULL DEFAULT '',
				scope VARCHAR(16) NOT NULL,
				action VARCHAR(16) NOT NULL,
				status VARCHAR(16) NOT NULL DEFAULT 'open',
				actor_id VARCHAR(191) NOT NULL DEFAULT '',
				actor_email VARCHAR(320) NOT NULL DEFAULT '',
				source_ref TEXT NOT NULL DEFAULT '',
				findings_json ${json} NOT NULL DEFAULT '[]',
				finding_count INTEGER NOT NULL DEFAULT 0,
				ocr_status VARCHAR(48) NOT NULL DEFAULT 'scanned',
				created_at BIGINT NOT NULL,
				resolved_at BIGINT,
				resolved_by VARCHAR(191),
				resolution_note TEXT NOT NULL DEFAULT ''
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; duplicate-index errors on
		// later boots are expected there and ignored. Key columns are
		// VARCHAR(191) so composite keys stay inside MySQL index limits.
		for (const index of [
			"CREATE INDEX ep_guard_rules_enabled_idx ON ep_guard_rules (enabled, scope)",
			"CREATE INDEX ep_guard_incidents_status_idx ON ep_guard_incidents (status, created_at)",
			"CREATE INDEX ep_guard_incidents_actor_idx ON ep_guard_incidents (actor_id, created_at)",
			"CREATE INDEX ep_guard_incidents_rule_idx ON ep_guard_incidents (rule_id, created_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}

/* -------------------------------------------------------------------- rules */

export type GuardRuleRecord = {
	id: string;
	name: string;
	enabled: boolean;
	scope: GuardScope;
	action: GuardAction;
	detectors: GuardDetector[];
	minCount: number;
	createdBy: string;
	createdAt: number;
	updatedAt: number;
};

export function ruleRowToRecord(row: GuardRuleRow): GuardRuleRecord {
	let detectors: GuardDetector[] = [];
	try {
		const parsed = JSON.parse(row.detectors_json) as unknown;
		if (Array.isArray(parsed)) detectors = parsed as GuardDetector[];
	} catch {
		detectors = [];
	}
	return {
		id: row.id,
		name: row.name,
		enabled: Number(row.enabled) === 1,
		scope: row.scope as GuardScope,
		action: row.action as GuardAction,
		detectors,
		minCount: Number(row.min_count) || 1,
		createdBy: row.created_by,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

export async function listGuardRules(db: Db): Promise<GuardRuleRecord[]> {
	const { results } = await db
		.prepare("SELECT * FROM ep_guard_rules ORDER BY created_at ASC LIMIT 500")
		.all<GuardRuleRow>();
	return (results ?? []).map(ruleRowToRecord);
}

export async function getGuardRule(db: Db, id: string): Promise<GuardRuleRecord | null> {
	const row = await db.prepare("SELECT * FROM ep_guard_rules WHERE id = ? LIMIT 1").bind(id).first<GuardRuleRow>();
	return row ? ruleRowToRecord(row) : null;
}

export async function insertGuardRule(db: Db, record: GuardRuleRecord): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_guard_rules (id, name, enabled, scope, action, detectors_json, min_count, created_by, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			record.id, record.name, record.enabled ? 1 : 0, record.scope, record.action,
			JSON.stringify(record.detectors), record.minCount, record.createdBy, record.createdAt, record.updatedAt,
		)
		.run();
}

export async function updateGuardRule(db: Db, record: GuardRuleRecord): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE ep_guard_rules SET name = ?, enabled = ?, scope = ?, action = ?, detectors_json = ?, min_count = ?, updated_at = ?
			 WHERE id = ?`,
		)
		.bind(
			record.name, record.enabled ? 1 : 0, record.scope, record.action,
			JSON.stringify(record.detectors), record.minCount, record.updatedAt, record.id,
		)
		.run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}

export async function deleteGuardRule(db: Db, id: string): Promise<boolean> {
	const result = await db.prepare("DELETE FROM ep_guard_rules WHERE id = ?").bind(id).run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}

/* ---------------------------------------------------------------- incidents */

export type GuardIncidentRecord = {
	id: string;
	ruleId: string | null;
	ruleName: string;
	scope: string;
	action: string;
	status: string;
	actorId: string;
	actorEmail: string;
	sourceRef: string;
	findings: GuardFinding[];
	findingCount: number;
	ocrStatus: string;
	createdAt: number;
	resolvedAt: number | null;
	resolvedBy: string | null;
	resolutionNote: string;
};

export function incidentRowToRecord(row: GuardIncidentRow): GuardIncidentRecord {
	let findings: GuardFinding[] = [];
	try {
		const parsed = JSON.parse(row.findings_json) as unknown;
		if (Array.isArray(parsed)) findings = parsed as GuardFinding[];
	} catch {
		findings = [];
	}
	return {
		id: row.id,
		ruleId: row.rule_id,
		ruleName: row.rule_name,
		scope: row.scope,
		action: row.action,
		status: row.status,
		actorId: row.actor_id,
		actorEmail: row.actor_email,
		sourceRef: row.source_ref,
		findings,
		findingCount: Number(row.finding_count) || 0,
		ocrStatus: row.ocr_status,
		createdAt: Number(row.created_at),
		resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
		resolvedBy: row.resolved_by,
		resolutionNote: row.resolution_note,
	};
}

export async function insertGuardIncident(db: Db, record: GuardIncidentRecord): Promise<void> {
	await db
		.prepare(
			`INSERT INTO ep_guard_incidents (id, rule_id, rule_name, scope, action, status, actor_id, actor_email,
				source_ref, findings_json, finding_count, ocr_status, created_at, resolved_at, resolved_by, resolution_note)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			record.id, record.ruleId, record.ruleName, record.scope, record.action, record.status, record.actorId,
			record.actorEmail, record.sourceRef, JSON.stringify(record.findings), record.findingCount,
			record.ocrStatus, record.createdAt, record.resolvedAt, record.resolvedBy, record.resolutionNote,
		)
		.run();
}

export async function listGuardIncidents(
	db: Db,
	options: { status?: string; limit?: number } = {},
): Promise<GuardIncidentRecord[]> {
	const limit = Math.max(1, Math.min(500, options.limit ?? 200));
	const { results } = options.status
		? await db
				.prepare("SELECT * FROM ep_guard_incidents WHERE status = ? ORDER BY created_at DESC LIMIT ?")
				.bind(options.status, limit)
				.all<GuardIncidentRow>()
		: await db
				.prepare("SELECT * FROM ep_guard_incidents ORDER BY created_at DESC LIMIT ?")
				.bind(limit)
				.all<GuardIncidentRow>();
	return (results ?? []).map(incidentRowToRecord);
}

export async function getGuardIncident(db: Db, id: string): Promise<GuardIncidentRecord | null> {
	const row = await db.prepare("SELECT * FROM ep_guard_incidents WHERE id = ? LIMIT 1").bind(id).first<GuardIncidentRow>();
	return row ? incidentRowToRecord(row) : null;
}

/** Resolves (or reopens) an incident; returns false when it does not exist. */
export async function resolveGuardIncident(
	db: Db,
	id: string,
	resolution: { status: "resolved" | "open"; resolvedBy: string; note: string; now: number },
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE ep_guard_incidents SET status = ?, resolved_at = ?, resolved_by = ?, resolution_note = ?
			 WHERE id = ?`,
		)
		.bind(
			resolution.status,
			resolution.status === "resolved" ? resolution.now : null,
			resolution.status === "resolved" ? resolution.resolvedBy : null,
			resolution.note,
			id,
		)
		.run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}
