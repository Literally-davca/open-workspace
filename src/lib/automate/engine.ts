/*
 * The OpenAutomate run engine: walks a definition's steps in order, renders
 * parameters, evaluates conditions, pauses at approval steps and records a
 * result per step. It is pure orchestration — the caller injects the executor
 * that actually performs an action (send mail, create task, …) — so the
 * semantics are unit-testable without a database.
 */

import {
	AUTOMATE_AI_STEP_TIMEOUT_MS,
	AUTOMATE_RUN_TIMEOUT_MS,
	AUTOMATE_STEP_TIMEOUT_MS,
	boundForHistory,
	evaluateCondition,
	redactSecrets,
	renderParams,
	type AutomateContext,
	type AutomateDefinition,
	type AutomateStep,
} from "./definition";

export type StepStatus = "success" | "skipped" | "failed" | "waiting_approval";
export type RunStatus = "running" | "succeeded" | "failed" | "skipped" | "waiting_approval" | "rejected";

export type StepResult = {
	stepId: string;
	type: string;
	status: StepStatus;
	startedAt: number;
	finishedAt: number;
	durationMs: number;
	/** Rendered parameters, secrets masked and long values truncated. */
	input: Record<string, string>;
	output?: Record<string, unknown>;
	error?: string;
	note?: string;
};

export type EngineOutcome = {
	status: Exclude<RunStatus, "running">;
	/** Index of the next step to run when resuming after an approval. */
	nextIndex: number;
	stepResults: StepResult[];
	context: AutomateContext;
	error?: string;
	/** The approval step the run is paused at, when waiting. */
	approvalStep?: AutomateStep;
};

export type StepExecutor = (
	step: AutomateStep,
	renderedParams: Record<string, string>,
	context: AutomateContext,
) => Promise<Record<string, unknown>>;

export type EngineOptions = {
	startIndex?: number;
	/** Results of steps that already ran (kept when resuming after approval). */
	priorResults?: StepResult[];
	stepTimeoutMs?: number;
	runTimeoutMs?: number;
	now?: () => number;
	/** Called after each step settles, so the caller can persist progress. */
	onStep?: (result: StepResult) => void | Promise<void>;
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
		promise.then(
			(value) => { clearTimeout(timer); resolve(value); },
			(error) => { clearTimeout(timer); reject(error); },
		);
	});
}

const historyValue = <T,>(value: T): T => boundForHistory(redactSecrets(value));

/**
 * Runs steps from `startIndex`. Approval steps consult
 * `context.approvals[stepId]`: no decision pauses the run
 * (`waiting_approval`, resumable from the same index once the decision is
 * recorded), "rejected" ends it as `rejected`, "approved" continues.
 */
export async function executeDefinition(
	definition: AutomateDefinition,
	context: AutomateContext,
	executor: StepExecutor,
	options: EngineOptions = {},
): Promise<EngineOutcome> {
	const now = options.now ?? Date.now;
	const runStartedAt = now();
	const runTimeoutMs = options.runTimeoutMs ?? AUTOMATE_RUN_TIMEOUT_MS;
	const stepResults: StepResult[] = [...(options.priorResults ?? [])];
	let skipNext = false;

	const record = async (result: StepResult) => {
		stepResults.push(result);
		await options.onStep?.(result);
	};

	for (let index = options.startIndex ?? 0; index < definition.steps.length; index += 1) {
		const step = definition.steps[index];
		const startedAt = now();
		const finish = (partial: Partial<StepResult>): StepResult => ({
			stepId: step.id,
			type: step.type,
			status: "success",
			startedAt,
			finishedAt: now(),
			durationMs: Math.max(0, now() - startedAt),
			input: historyValue(step.type === "code" ? { ...step.params, code: `[${(step.params.code ?? "").length} chars of code]` } : renderParams(step.params, context)),
			...partial,
		});

		if (now() - runStartedAt > runTimeoutMs) {
			const error = `Run timed out after ${Math.round(runTimeoutMs / 1000)}s`;
			await record(finish({ status: "failed", error }));
			return { status: "failed", nextIndex: index, stepResults, context, error };
		}

		if (skipNext) {
			skipNext = false;
			await record(finish({ status: "skipped", note: "Skipped by the previous condition" }));
			continue;
		}

		if (step.condition && !evaluateCondition(step.condition, context)) {
			await record(finish({ status: "skipped", note: "Step condition was false" }));
			continue;
		}

		if (step.type === "condition") {
			const result = evaluateCondition(
				{ left: step.params.left ?? "", operator: (step.params.operator ?? "equals") as never, right: step.params.right },
				context,
			);
			context.steps[step.id] = { result };
			await record(finish({ output: { result } }));
			if (!result) {
				if ((step.params.onFalse ?? "stop") === "skip_next") {
					skipNext = true;
					continue;
				}
				return { status: "skipped", nextIndex: index + 1, stepResults, context };
			}
			continue;
		}

		if (step.type === "approval") {
			const decision = context.approvals[step.id];
			if (!decision) {
				await record(finish({ status: "waiting_approval", note: "Waiting for approval" }));
				return { status: "waiting_approval", nextIndex: index, stepResults, context, approvalStep: step };
			}
			context.steps[step.id] = { decision: decision.decision, decidedBy: decision.decidedBy };
			if (decision.decision === "rejected") {
				await record(finish({ status: "skipped", output: { decision: "rejected", decidedBy: decision.decidedBy }, note: decision.note }));
				return { status: "rejected", nextIndex: index + 1, stepResults, context };
			}
			await record(finish({ output: { decision: "approved", decidedBy: decision.decidedBy }, note: decision.note }));
			continue;
		}

		// Code steps: the code and its domain allowlist are NEVER template-rendered.
		// Substituting {{trigger.*}} into source would let whoever sent the
		// triggering mail/form inject code running as the flow owner; scripts
		// read ow.variables / ow.trigger instead. Only saveAs is rendered.
		const rendered = step.type === "code"
			? { ...step.params, ...(step.params.saveAs ? { saveAs: renderParams({ saveAs: step.params.saveAs }, context).saveAs } : {}) }
			: renderParams(step.params, context);
		try {
			const codeTimeoutMs = step.type === "code"
				? (Math.min(Math.max(Number(step.params.timeoutSeconds) || 5, 1), 30) + 5) * 1000
				: undefined;
			const timeoutMs = options.stepTimeoutMs ?? codeTimeoutMs ?? (step.type === "ai" ? AUTOMATE_AI_STEP_TIMEOUT_MS : AUTOMATE_STEP_TIMEOUT_MS);
			const output = await withTimeout(executor(step, rendered, context), timeoutMs, `Step "${step.id}" (${step.type})`);
			context.steps[step.id] = output ?? {};
			const saveAs = rendered.saveAs?.trim();
			if (saveAs && output && typeof output.text === "string") context.variables[saveAs] = output.text;
			if (step.type === "set_variable" && rendered.name) {
				context.variables[rendered.name] = rendered.value ?? "";
			}
			if (step.type === "code" && output && typeof output.variables === "object" && output.variables !== null) {
				for (const [name, value] of Object.entries(output.variables as Record<string, unknown>)) {
					if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && typeof value === "string") context.variables[name] = value.slice(0, 20_000);
				}
			}
			await record(finish({ input: historyValue(step.type === "code" ? { ...rendered, code: `[${(rendered.code ?? "").length} chars of code]` } : rendered), output: historyValue(output ?? {}) }));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			await record(finish({ input: historyValue(step.type === "code" ? { ...rendered, code: `[${(rendered.code ?? "").length} chars of code]` } : rendered), status: "failed", error: message.slice(0, 1_000) }));
			return { status: "failed", nextIndex: index, stepResults, context, error: message };
		}
	}

	return { status: "succeeded", nextIndex: definition.steps.length, stepResults, context };
}
