import { generateText } from "ai";
import { getAgentModel } from "@/lib/agent/model";
import { getAgentEnabled } from "@/lib/agent/provider";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { recordAiUsage } from "@/lib/ai/usage";
import type { GridValue } from "./sheets-charts";
import {
	formulaRepairSystemPrompt,
	formulaRepairUserPrompt,
	parseFormulaRepairProposal,
	type FormulaRepairProposal,
} from "./sheets-wave1";
import {
	cellAiSystemPrompt,
	cellAiUserPrompt,
	generateChartSystemPrompt,
	generateChartUserPrompt,
	generateTableSystemPrompt,
	MAX_AI_RESULT_CHARS,
	parseChartProposal,
	parseSmartFillAiResult,
	parseTableProposal,
	smartFillSystemPrompt,
	smartFillUserPrompt,
	validateCellAiInput,
	type ChartProposal,
	type SheetsAiErrorCode,
	type SmartFillExample,
	type TableProposal,
} from "./sheets-ai";

/** A Sheets AI failure the UI can explain, as opposed to a provider crash. */
export class SheetsAiError extends Error {
	constructor(readonly code: SheetsAiErrorCode) {
		super(`Sheets AI unavailable: ${code}`);
		this.name = "SheetsAiError";
	}
}

export type SheetsAiRequest =
	| { kind: "cell"; prompt: string; inputs: string[] }
	| { kind: "smart-fill"; examples: SmartFillExample[]; rows: GridValue[][] }
	| { kind: "table"; prompt: string }
	| { kind: "chart"; prompt: string; rangeText: string; grid: GridValue[][] }
	| { kind: "formula-repair"; cell: string; formula: string; errorText?: string; context?: string };

export type SheetsAiResult =
	| { kind: "cell"; result: string }
	| { kind: "smart-fill"; values: (string | null)[] }
	| { kind: "table"; proposal: TableProposal }
	| { kind: "chart"; proposal: ChartProposal }
	| { kind: "formula-repair"; proposal: FormulaRepairProposal };

const MAX_OUTPUT_TOKENS: Record<SheetsAiRequest["kind"], number> = {
	cell: 600,
	"smart-fill": 4_000,
	table: 4_000,
	chart: 300,
	"formula-repair": 800,
};

/**
 * One provider call through the configured AI provider (the same path the
 * writing tools and smart replies use; Sheets is not mailbox-bound, so the
 * server's default model applies). Callers must already have checked that
 * the user may edit the file; input sizes are re-validated here so the route
 * is not the only line of defence.
 */
export async function runSheetsAi(
	env: CloudflareEnv,
	input: { userId: string; locale: string; request: SheetsAiRequest },
): Promise<SheetsAiResult> {
	const { request } = input;
	if (request.kind === "cell") {
		const invalid = validateCellAiInput(request.prompt, request.inputs);
		if (invalid) throw new SheetsAiError(invalid);
	}
	if (!await getAgentEnabled(env)) throw new SheetsAiError("disabled");
	if (!await allowAgentRequest(env, `sheets-ai:${input.userId}`)) throw new SheetsAiError("rate_limited");
	const selection = await getAgentModel(env);
	if (!selection) throw new SheetsAiError("not_configured");

	const system =
		request.kind === "cell"
			? cellAiSystemPrompt(input.locale)
			: request.kind === "smart-fill"
				? smartFillSystemPrompt(input.locale)
				: request.kind === "table"
					? generateTableSystemPrompt(input.locale)
					: request.kind === "formula-repair"
					? formulaRepairSystemPrompt(input.locale)
					: generateChartSystemPrompt(input.locale);
	const prompt =
		request.kind === "cell"
			? cellAiUserPrompt(request.prompt, request.inputs)
			: request.kind === "smart-fill"
				? smartFillUserPrompt(request.examples, request.rows)
				: request.kind === "table"
					? `Request: ${request.prompt}`
					: request.kind === "formula-repair"
					? formulaRepairUserPrompt(request)
					: generateChartUserPrompt(request.prompt, request.rangeText, request.grid);

	let text: string;
	try {
		const generated = await generateText({
			model: selection.model,
			system,
			prompt,
			maxOutputTokens: MAX_OUTPUT_TOKENS[request.kind],
			onStepFinish: async ({ usage }) => {
				await recordAiUsage({ env, details: selection, usage, source: "sheets_ai" });
			},
		});
		text = generated.text.trim();
	} catch {
		throw new SheetsAiError("provider_failed");
	}
	if (!text) throw new SheetsAiError("empty");

	switch (request.kind) {
		case "cell":
			return { kind: "cell", result: text.slice(0, MAX_AI_RESULT_CHARS) };
		case "smart-fill": {
			const values = parseSmartFillAiResult(text, request.rows.length);
			if (!values) throw new SheetsAiError("invalid_proposal");
			return { kind: "smart-fill", values };
		}
		case "table": {
			const proposal = parseTableProposal(text);
			if (!proposal) throw new SheetsAiError("invalid_proposal");
			return { kind: "table", proposal };
		}
		case "chart": {
			const proposal = parseChartProposal(text, request.rangeText);
			if (!proposal) throw new SheetsAiError("invalid_proposal");
			return { kind: "chart", proposal };
		}
		case "formula-repair": {
			const proposal = parseFormulaRepairProposal(text);
			if (!proposal) throw new SheetsAiError("invalid_proposal");
			return { kind: "formula-repair", proposal };
		}
	}
}
