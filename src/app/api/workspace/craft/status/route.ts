import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { CRAFT_APP_LIST, type CraftAppId } from "@/lib/workspace/craft-apps";

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const bundlesRoot = path.join(process.cwd(), "public", "craft-bundles");
	const installed: Record<CraftAppId, boolean> = {} as Record<CraftAppId, boolean>;
	for (const app of CRAFT_APP_LIST) {
		installed[app.id] = fs.existsSync(path.join(bundlesRoot, app.id, "index.html"));
	}

	return NextResponse.json({ installed }, { headers: { "Cache-Control": "no-store" } });
}
