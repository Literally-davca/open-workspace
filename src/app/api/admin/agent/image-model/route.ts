import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	getAgentImageSettings,
	resolveImageGenerationCapability,
	saveAgentImageSettings,
} from "@/lib/workspace/ai-image";

const schema = z.object({
	mode: z.enum(["auto", "custom", "disabled"]),
	modelId: z.string().max(160).default(""),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (user.role !== "admin") {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	const settings = await getAgentImageSettings(env.DB);
	const capability = await resolveImageGenerationCapability(env);
	return NextResponse.json({ settings, capability }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (user.role !== "admin") {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	const raw = await request.json().catch(() => null);
	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid settings" }, { status: 400 });
	}
	await saveAgentImageSettings(env.DB, parsed.data);
	const capability = await resolveImageGenerationCapability(env);
	return NextResponse.json({ settings: parsed.data, capability });
}
