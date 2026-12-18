import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { getLiveKitConfig } from "@/lib/workspace/livekit";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/** Whether the Calendar event editor may offer an OpenMeet video call link. */
export async function GET() {
	const env = getEnv();
	const meetEnabled = await isWorkspaceModuleEnabled(env.DB, "meet");
	if (!meetEnabled) {
		return NextResponse.json({ ready: false }, { headers: { "Cache-Control": "no-store" } });
	}
	const ready = getLiveKitConfig(env).enabled;
	return NextResponse.json({ ready }, { headers: { "Cache-Control": "no-store" } });
}
