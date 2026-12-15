import { NextResponse } from "next/server";
import { isAppAvailable } from "@/lib/apps/availability";
import { getEnv } from "@/lib/cloudflare";
import { getChosenVideoProvider, listVideoProviders } from "@/lib/meetings/settings";
import { getLiveKitConfig } from "@/lib/workspace/livekit";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/** Whether the event editor may offer a video call. A switched-off Calls app answers 404, as if it did not exist. */
export async function GET() {
	const env = getEnv();
	if (!(await isAppAvailable(env, "app-calls"))) {
		return NextResponse.json({ error: "This app is not available" }, { status: 404 });
	}
	const meetEnabled = await isWorkspaceModuleEnabled(env.DB, "meet");
	const chosen = await getChosenVideoProvider(env);
	const providerReady = chosen !== null && listVideoProviders().some((provider) => provider.provider === chosen);
	const ready = providerReady || (meetEnabled && getLiveKitConfig(env).enabled);
	return NextResponse.json({ ready }, { headers: { "Cache-Control": "no-store" } });
}
