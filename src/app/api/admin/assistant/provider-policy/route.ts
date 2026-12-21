import { NextResponse } from "next/server";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	getAiProviderPolicy,
	INSTANCE_SCOPE,
	PREF_AI_PROVIDER_POLICY,
	sanitizeAiProviderPolicy,
	setPreference,
} from "@/lib/workspace/preferences";

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	const policy = await getAiProviderPolicy(env.DB);
	return NextResponse.json({ policy }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const policy = sanitizeAiProviderPolicy(raw);
	await setPreference(env.DB, INSTANCE_SCOPE, PREF_AI_PROVIDER_POLICY, policy);
	return NextResponse.json({ policy }, { headers: { "Cache-Control": "no-store" } });
}
