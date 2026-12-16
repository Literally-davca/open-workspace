import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { requireSessionUser } from "@/lib/api/auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { listCloudflareAgentModels, listCompatibleAgentModels } from "@/lib/agent/provider-models";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { agentProviderError } from "@/lib/agent/errors";
import { getRequestLocale } from "@/lib/i18n/server";

const requestSchema = z.object({
	provider: z.enum(["cloudflare", "compatible"]),
	preset: z.enum(["openai", "anthropic", "openrouter", "groq", "custom"]),
	baseUrl: z.string().max(500),
	apiKey: z.string().max(2_000).optional(),
});

export async function POST(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!isPrimaryAdmin(session.user)) return Response.json({ error: "Forbidden" }, { status: 403 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = requestSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid provider details" }, { status: 400 });
	try {
		const result = parsed.data.provider === "cloudflare" ? await listCloudflareAgentModels(env) : await listCompatibleAgentModels(env, parsed.data);
		return Response.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		if (message.startsWith("Enter an API key") || message === "Provider returned no models") {
			return Response.json({ error: message }, { status: 400 });
		}
		const providerError = agentProviderError(error, await getRequestLocale());
		return Response.json({ error: providerError.message, code: providerError.code }, { status: 400 });
	}
}
