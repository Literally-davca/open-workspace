import { generateText } from "ai";
import { aiLimitExceeded, effectiveSettingsForUser, recordAiUsageDetail, userAiUsageThisMonth } from "@/lib/admin/org";
import { pdfText } from "@/lib/agent/binary-file-text";
import { getAgentModel } from "@/lib/agent/model";
import { calculateAgentCostUsdMicros } from "@/lib/agent/pricing";
import { getAgentEnabled } from "@/lib/agent/provider";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { recordAiUsage } from "@/lib/ai/usage";
import { newId } from "@/lib/ids";
import type { FormField, FormResponseItem } from "./forms";
import {
	citedResponseIds,
	MAX_GENERATED_QUESTIONS,
	MAX_PDF_TEXT_CHARS,
	ocrChain,
	parseGeneratedQuestions,
	parseOcrConfig,
	questionsFromPdfPrompt,
	resolveOcrProviders,
	responsesDigest,
	stripUnknownCitations,
	summaryPrompt,
	type PdfTextSource,
} from "./forms-ai";

export type FormsAiErrorCode =
	| "disabled"
	| "not_configured"
	| "rate_limited"
	| "limit_exceeded"
	| "no_text_layer"
	| "provider_failed"
	| "empty"
	| "no_responses";

export class FormsAiError extends Error {
	constructor(readonly code: FormsAiErrorCode) {
		super(`Forms AI unavailable: ${code}`);
		this.name = "FormsAiError";
	}
}

/**
 * One provider call for Forms AI, through the configured AI provider (same
 * path as Sheets AI). Usage is recorded twice on purpose: the legacy
 * ai_usage totals (source forms_ai_*) and the detailed per-user/module row
 * the Admin AI report reads. OU/group AI switches and monthly caps are
 * enforced before the call; prompt content is never stored.
 */
async function runFormsAi(
	env: CloudflareEnv,
	input: { userId: string; action: "questions" | "summary"; system: string; prompt: string; maxOutputTokens: number },
): Promise<string> {
	if (!(await getAgentEnabled(env))) throw new FormsAiError("disabled");
	const settings = await effectiveSettingsForUser(env.DB, input.userId).catch(() => null);
	if (settings && !settings.aiEnabled) throw new FormsAiError("disabled");
	if (settings && (settings.aiMonthlyTokenLimit !== null || settings.aiMonthlyCostLimitUsdMicros !== null)) {
		const usage = await userAiUsageThisMonth(env.DB, input.userId);
		if (aiLimitExceeded(usage, settings)) throw new FormsAiError("limit_exceeded");
	}
	if (!(await allowAgentRequest(env, `forms-ai:${input.userId}`))) throw new FormsAiError("rate_limited");
	const selection = await getAgentModel(env);
	if (!selection) throw new FormsAiError("not_configured");
	let text: string;
	try {
		const generated = await generateText({
			model: selection.model,
			system: input.system,
			prompt: input.prompt,
			maxOutputTokens: input.maxOutputTokens,
			onStepFinish: async ({ usage }) => {
				await recordAiUsage({ env, details: selection, usage, source: `forms_ai_${input.action}` });
				await recordAiUsageDetail(env.DB, {
					id: newId("usage"),
					userId: input.userId,
					module: "forms",
					provider: selection.provider,
					model: selection.modelId,
					inputTokens: usage.inputTokens ?? null,
					outputTokens: usage.outputTokens ?? null,
					costUsdMicros: calculateAgentCostUsdMicros(usage, selection.rates),
				});
			},
		});
		text = generated.text.trim();
	} catch {
		throw new FormsAiError("provider_failed");
	}
	if (!text) throw new FormsAiError("empty");
	return text;
}

/**
 * Questions from a PDF, following David's OCR chain:
 * paddleocr-rapidocr-onnx (optional profile, not always running) ->
 * tesseract fallback -> PDF text layer. OCR steps only run when the
 * operator enabled the profile (OCR_PROFILE + sidecar endpoint, see
 * forms-ai.ts); with the profile off this is text-layer only and a scanned
 * PDF gets "no_text_layer" instead of invented questions. No models are
 * downloaded by this app.
 */
export async function generateQuestionsFromPdf(
	env: CloudflareEnv,
	input: { userId: string; locale: string; bytes: Uint8Array; count: number },
): Promise<{ fields: FormField[]; source: PdfTextSource }> {
	const ocrConfig = parseOcrConfig(env as unknown as Record<string, string | undefined>);
	const providers = new Map(resolveOcrProviders(ocrConfig).map((provider) => [provider.kind, provider]));
	let text = "";
	let source: PdfTextSource = "text_layer";
	for (const step of ocrChain(ocrConfig)) {
		if (step === "text-layer") {
			const extracted = await pdfText(input.bytes, MAX_PDF_TEXT_CHARS);
			text = extracted?.text.trim() ?? "";
			source = "text_layer";
		} else {
			const provider = providers.get(step);
			if (!provider) continue;
			const result = await provider.extractText(input.bytes, ocrConfig).catch(() => null);
			text = result?.text.trim().slice(0, MAX_PDF_TEXT_CHARS) ?? "";
			source = step;
		}
		if (text) break;
	}
	if (!text) throw new FormsAiError("no_text_layer");
	const count = Math.max(1, Math.min(MAX_GENERATED_QUESTIONS, Math.floor(input.count) || 5));
	const prompt = questionsFromPdfPrompt(input.locale, count);
	const raw = await runFormsAi(env, {
		userId: input.userId,
		action: "questions",
		system: prompt.system,
		prompt: prompt.user(text),
		maxOutputTokens: 4000,
	});
	const fields = parseGeneratedQuestions(raw);
	if (fields.length === 0) throw new FormsAiError("empty");
	return { fields, source };
}

/** Response summary whose citations are validated against real response ids. */
export async function summarizeFormResponses(
	env: CloudflareEnv,
	input: { userId: string; locale: string; fields: FormField[]; responses: FormResponseItem[] },
): Promise<{ summary: string; citedResponseIds: string[] }> {
	const digest = responsesDigest(input.fields, input.responses);
	if (!digest) throw new FormsAiError("no_responses");
	const raw = await runFormsAi(env, {
		userId: input.userId,
		action: "summary",
		system: summaryPrompt(input.locale),
		prompt: `Summarise these form responses:\n\n${digest}`,
		maxOutputTokens: 1500,
	});
	const knownIds = new Set(input.responses.map((r) => r.id));
	const summary = stripUnknownCitations(raw, knownIds);
	return { summary, citedResponseIds: citedResponseIds(summary, knownIds) };
}
