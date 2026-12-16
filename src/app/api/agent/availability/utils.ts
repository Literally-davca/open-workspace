import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getAgentEnabled, getAgentProviderPublicConfig } from "@/lib/agent/provider";

export async function GET(request: Request) {
	const env = getEnv();
	if (!await getCurrentUser(env, request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
	// The gate is the assistant's own admin toggle plus a configured AI provider, never the Mail app.
	const [enabled, provider] = await Promise.all([getAgentEnabled(env), getAgentProviderPublicConfig(env)]);
	return Response.json({ enabled, providerConfigured: provider.configured }, { headers: { "Cache-Control": "no-store" } });
}
