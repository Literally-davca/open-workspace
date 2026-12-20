import { generateText } from "ai";
import { getAgentModel } from "@/lib/agent/model";
import { getAgentEnabled } from "@/lib/agent/provider";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { recordAiUsage } from "@/lib/ai/usage";

export type DriveAiErrorCode = "disabled" | "not_configured" | "rate_limited" | "empty" | "provider_failed";

export class DriveAiError extends Error {
	constructor(readonly code: DriveAiErrorCode) {
		super(`Drive AI unavailable: ${code}`);
		this.name = "DriveAiError";
	}
}

export const DRIVE_AI_ERROR_STATUS: Record<DriveAiErrorCode, number> = {
	disabled: 403,
	not_configured: 503,
	rate_limited: 429,
	empty: 502,
	provider_failed: 502,
};

/**
 * One provider call through the configured AI provider — the same path
 * Sheets AI and the writing tools use. Callers must already have checked
 * the user's permission on every file whose content goes into the prompt.
 */
export async function runDriveAi(
	env: CloudflareEnv,
	input: { userId: string; source: string; system: string; prompt: string; maxOutputTokens?: number },
): Promise<string> {
	if (!await getAgentEnabled(env)) throw new DriveAiError("disabled");
	if (!await allowAgentRequest(env, `${input.source}:${input.userId}`)) throw new DriveAiError("rate_limited");
	const selection = await getAgentModel(env);
	if (!selection) throw new DriveAiError("not_configured");
	let text: string;
	try {
		const generated = await generateText({
			model: selection.model,
			system: input.system,
			prompt: input.prompt,
			maxOutputTokens: input.maxOutputTokens ?? 2_000,
			onStepFinish: async ({ usage }) => {
				await recordAiUsage({ env, details: selection, usage, source: input.source });
			},
		});
		text = generated.text.trim();
	} catch {
		throw new DriveAiError("provider_failed");
	}
	if (!text) throw new DriveAiError("empty");
	return text;
}
