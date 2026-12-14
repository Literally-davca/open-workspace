import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getLiveKitConfig } from "@/lib/workspace/livekit";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

export async function GET() {
	const env = getEnv();
	const meetEnabled = await isWorkspaceModuleEnabled(env.DB, "meet");
	const ready = meetEnabled && getLiveKitConfig(env).enabled;
	return NextResponse.json({ ready }, { headers: { "Cache-Control": "no-store" } });
}
