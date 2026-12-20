/*
 * OpenGuard service: rule CRUD, text/file scanning and incident recording.
 * Scanning itself is pure (core.ts); this layer loads rules, records one
 * incident per matched rule (masked findings only) and turns an unscannable
 * file into the fail-closed/skip decision from core.decideUnscanned.
 */

import { newId } from "@/lib/ids";
import {
	decideUnscanned,
	evaluateGuard,
	ruleAppliesToScope,
	validateGuardRuleInput,
	type GuardAction,
	type GuardEvaluation,
	type GuardRule,
	type GuardScanScope,
} from "./core";
import { GUARD_MAX_FILE_BYTES, extractGuardText } from "./ocr";
import {
	deleteGuardRule,
	ensureGuardTables,
	getGuardRule,
	insertGuardIncident,
	insertGuardRule,
	listGuardRules,
	updateGuardRule,
	type GuardRuleRecord,
} from "./store";

export class GuardError extends Error {
	constructor(
		message: string,
		readonly status = 400,
	) {
		super(message);
		this.name = "GuardError";
	}
}

export type GuardActor = { id: string; email: string };

export type GuardScanResult = {
	decision: GuardEvaluation["decision"];
	matches: GuardEvaluation["matches"];
	truncated: boolean;
	/** scanned | ocr:<provider> | text-layer | office | skipped-no-ocr | skipped-unsupported */
	extractionStatus: string;
	incidentIds: string[];
};

/* -------------------------------------------------------------------- rules */

export async function createGuardRule(
	env: CloudflareEnv,
	actor: GuardActor,
	input: unknown,
): Promise<GuardRuleRecord> {
	const validated = validateGuardRuleInput(input);
	if (!validated.ok) throw new GuardError(validated.error);
	await ensureGuardTables(env.DB);
	const now = Date.now();
	const record: GuardRuleRecord = {
		id: newId("grd"),
		...validated.value,
		createdBy: actor.id,
		createdAt: now,
		updatedAt: now,
	};
	await insertGuardRule(env.DB, record);
	return record;
}

export async function updateGuardRuleFromInput(
	env: CloudflareEnv,
	id: string,
	input: unknown,
): Promise<GuardRuleRecord> {
	const validated = validateGuardRuleInput(input);
	if (!validated.ok) throw new GuardError(validated.error);
	await ensureGuardTables(env.DB);
	const existing = await getGuardRule(env.DB, id);
	if (!existing) throw new GuardError("Rule not found", 404);
	const record: GuardRuleRecord = { ...existing, ...validated.value, updatedAt: Date.now() };
	await updateGuardRule(env.DB, record);
	return record;
}

export async function removeGuardRule(env: CloudflareEnv, id: string): Promise<void> {
	await ensureGuardTables(env.DB);
	if (!(await deleteGuardRule(env.DB, id))) throw new GuardError("Rule not found", 404);
}

/* ------------------------------------------------------------------ scanning */

async function recordMatches(
	env: CloudflareEnv,
	input: { actor: GuardActor; scope: GuardScanScope; sourceRef: string; extractionStatus: string },
	evaluation: GuardEvaluation,
): Promise<string[]> {
	const incidentIds: string[] = [];
	for (const match of evaluation.matches) {
		const id = newId("ginc");
		await insertGuardIncident(env.DB, {
			id,
			ruleId: match.ruleId,
			ruleName: match.ruleName,
			scope: input.scope,
			action: match.action,
			// Quarantine holds the content back pending admin review; the
			// content itself is not stored (masked findings only), so after
			// resolving, the user sends/shares it again.
			status: match.action === "quarantine" ? "quarantined" : "open",
			actorId: input.actor.id,
			actorEmail: input.actor.email,
			sourceRef: input.sourceRef.slice(0, 500),
			findings: match.findings,
			findingCount: match.count,
			ocrStatus: input.extractionStatus,
			createdAt: Date.now(),
			resolvedAt: null,
			resolvedBy: null,
			resolutionNote: "",
		});
		incidentIds.push(id);
	}
	return incidentIds;
}

export async function scanGuardText(
	env: CloudflareEnv,
	input: {
		actor: GuardActor;
		scope: GuardScanScope;
		text: string;
		sourceRef?: string;
		/** Record incidents (enforcement paths); the test-scan UI passes false. */
		record?: boolean;
		extractionStatus?: string;
	},
): Promise<GuardScanResult> {
	await ensureGuardTables(env.DB);
	const rules = (await listGuardRules(env.DB)) as GuardRule[];
	const evaluation = evaluateGuard(input.text, rules, input.scope);
	const extractionStatus = input.extractionStatus ?? "scanned";
	const incidentIds = input.record
		? await recordMatches(
				env,
				{ actor: input.actor, scope: input.scope, sourceRef: input.sourceRef ?? "", extractionStatus },
				evaluation,
			)
		: [];
	return { ...evaluation, extractionStatus, incidentIds };
}

/**
 * Scans file bytes (image/PDF/Office/text). When nothing could be extracted
 * (no OCR profile, unsupported type), block/quarantine rules for the scope
 * fail closed, warn rules warn, and monitor rules only record the skip as
 * an incident with zero findings — never a silent pass.
 */
export async function scanGuardFile(
	env: CloudflareEnv,
	input: {
		actor: GuardActor;
		scope: GuardScanScope;
		bytes: Uint8Array;
		contentType: string;
		name: string;
		sourceRef?: string;
		record?: boolean;
	},
): Promise<GuardScanResult> {
	await ensureGuardTables(env.DB);
	const extraction =
		input.bytes.length > GUARD_MAX_FILE_BYTES
			? { text: null, status: "skipped-unsupported" }
			: await extractGuardText(env, input);
	if (extraction.text !== null) {
		return scanGuardText(env, {
			actor: input.actor,
			scope: input.scope,
			text: extraction.text,
			sourceRef: input.sourceRef ?? input.name,
			record: input.record,
			extractionStatus: extraction.status,
		});
	}
	return scanGuardUnscannable(env, {
		actor: input.actor,
		scope: input.scope,
		sourceRef: input.sourceRef ?? input.name,
		record: input.record,
		extractionStatus: extraction.status,
	});
}

/**
 * Content that exists but cannot be scanned here (folder share, oversized
 * file, missing OCR profile): same fail-closed/skip decision as an
 * unscannable file, without pretending the content was checked.
 */
export async function scanGuardUnscannable(
	env: CloudflareEnv,
	input: {
		actor: GuardActor;
		scope: GuardScanScope;
		sourceRef?: string;
		record?: boolean;
		extractionStatus: string;
	},
): Promise<GuardScanResult> {
	await ensureGuardTables(env.DB);
	const extraction = { status: input.extractionStatus };
	const rules = (await listGuardRules(env.DB)) as GuardRule[];
	const applicable = rules.filter((rule) => ruleAppliesToScope(rule, input.scope));
	const unscanned = decideUnscanned(applicable.map((rule) => rule.action));
	const incidentIds: string[] = [];
	if (input.record && unscanned !== "allow") {
		// One skip incident per applicable rule so admins see which policy
		// could not be checked, with the reason in ocr_status.
		for (const rule of applicable) {
			const id = newId("ginc");
			await insertGuardIncident(env.DB, {
				id,
				ruleId: rule.id,
				ruleName: rule.name,
				scope: input.scope,
				action: rule.action,
				status: rule.action === "quarantine" ? "quarantined" : "open",
				actorId: input.actor.id,
				actorEmail: input.actor.email,
				sourceRef: (input.sourceRef ?? "").slice(0, 500),
				findings: [],
				findingCount: 0,
				ocrStatus: extraction.status,
				createdAt: Date.now(),
				resolvedAt: null,
				resolvedBy: null,
				resolutionNote: "",
			});
			incidentIds.push(id);
		}
	}
	return {
		decision: unscanned === "block" ? "block" : unscanned === "warn" ? "warn" : "allow",
		matches: [],
		truncated: false,
		extractionStatus: extraction.status,
		incidentIds,
	};
}

/** Actions of enabled rules for a scope (for messages/docs in callers). */
export async function guardActionsForScope(env: CloudflareEnv, scope: GuardScanScope): Promise<GuardAction[]> {
	await ensureGuardTables(env.DB);
	const rules = (await listGuardRules(env.DB)) as GuardRule[];
	return rules.filter((rule) => ruleAppliesToScope(rule, scope)).map((rule) => rule.action);
}
