import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	getEffectiveAppsMenuLayout,
	resetUserAppsMenuLayout,
	saveUserAppsMenuLayout,
} from "@/lib/workspace/apps-menu-prefs";

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const { layout, source } = await getEffectiveAppsMenuLayout(env.DB, auth.user.id);
	return NextResponse.json({ layout, source }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const payload = (raw && typeof raw === "object" && "layout" in raw) ? (raw as { layout: unknown }).layout : raw;
	const layout = await saveUserAppsMenuLayout(env.DB, auth.user.id, payload);
	return NextResponse.json({ layout }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	await resetUserAppsMenuLayout(env.DB, auth.user.id);
	// Reset means back to the instance default, not necessarily empty.
	const { layout, source } = await getEffectiveAppsMenuLayout(env.DB, auth.user.id);
	return NextResponse.json({ layout, source }, { headers: { "Cache-Control": "no-store" } });
}
