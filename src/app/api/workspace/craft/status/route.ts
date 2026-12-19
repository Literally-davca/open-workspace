import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { CRAFT_APP_LIST, type CraftAppId } from "@/lib/workspace/craft-apps";
import { getEnabledModulesMap } from "@/lib/workspace/modules";

/**
 * A bundle counts as installed only when its entry page AND a script/WASM
 * asset exist. An index.html left behind by a partial download otherwise
 * loads as a blank editor instead of the "bundle missing" screen.
 */
function bundleComplete(dir: string): boolean {
	try {
		if (!fs.existsSync(path.join(dir, "index.html"))) return false;
		const stack = [dir];
		while (stack.length > 0) {
			const current = stack.pop()!;
			for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
				if (entry.isDirectory()) stack.push(path.join(current, entry.name));
				else if (/\.(wasm|js)$/.test(entry.name) && fs.statSync(path.join(current, entry.name)).size > 0) return true;
			}
		}
		return false;
	} catch {
		return false;
	}
}

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	// Only enabled craft modules report bundle state; with none enabled
	// the endpoint is closed like the studio pages themselves.
	const modules = await getEnabledModulesMap(env.DB);
	const enabledApps = CRAFT_APP_LIST.filter((app) => modules[app.moduleId]);
	if (enabledApps.length === 0) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	const bundlesRoot = path.join(process.cwd(), "public", "craft-bundles");
	const installed: Record<CraftAppId, boolean> = {} as Record<CraftAppId, boolean>;
	for (const app of CRAFT_APP_LIST) {
		installed[app.id] = modules[app.moduleId]
			? bundleComplete(path.join(bundlesRoot, app.id))
			: false;
	}

	return NextResponse.json({ installed }, { headers: { "Cache-Control": "no-store" } });
}
