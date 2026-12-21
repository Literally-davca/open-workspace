import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	deletePreference,
	getHideTemplatesState,
	INSTANCE_SCOPE,
	PREF_HIDE_TEMPLATES,
	setPreference,
} from "@/lib/workspace/preferences";

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const state = await getHideTemplatesState(env.DB, auth.user.id);
	return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const body = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
	if (body.scope === "instance") {
		if (auth.user.role !== "admin") {
			return NextResponse.json({ error: "Forbidden" }, { status: 403 });
		}
		await setPreference(env.DB, INSTANCE_SCOPE, PREF_HIDE_TEMPLATES, Boolean(body.hidden));
	} else if (body.hidden === null) {
		await deletePreference(env.DB, auth.user.id, PREF_HIDE_TEMPLATES);
	} else {
		await setPreference(env.DB, auth.user.id, PREF_HIDE_TEMPLATES, Boolean(body.hidden));
	}
	const state = await getHideTemplatesState(env.DB, auth.user.id);
	return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
}
