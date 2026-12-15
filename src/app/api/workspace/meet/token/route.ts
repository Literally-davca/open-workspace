import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getPublicOrigin } from "@/lib/auth/oidc";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { createLiveKitToken, getLiveKitConfig, sanitizeRoomCode } from "@/lib/workspace/livekit";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const tokenSchema = z.object({
	room: z.string().min(3).max(64),
});

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
		return NextResponse.json({ error: "Meet module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const publicOrigin = getPublicOrigin(env, request);
	const cfg = getLiveKitConfig(env, publicOrigin);
	if (!cfg.enabled) {
		return NextResponse.json(
			{ enabled: false, error: "LiveKit is not configured (set LIVEKIT_URL or LIVEKIT_INTERNAL_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET)" },
			{ status: 200, headers: { "Cache-Control": "no-store" } },
		);
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 4 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = tokenSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid room code" }, { status: 400 });

	let room: string;
	try {
		room = sanitizeRoomCode(parsed.data.room);
	} catch {
		return NextResponse.json({ error: "Invalid room code" }, { status: 400 });
	}

	const token = createLiveKitToken(cfg, {
		identity: user.id,
		name: user.name || user.email,
		room,
	});

	return NextResponse.json(
		{
			enabled: true,
			url: cfg.url,
			room,
			token,
			participant: { id: user.id, name: user.name || user.email },
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
