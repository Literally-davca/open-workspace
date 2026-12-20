import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	heartbeatMindPresence,
	listMindPresence,
	loadMindMap,
	requireMindMutationOrigin,
	requireMindUser,
} from "@/lib/mind/server";

type Params = { params: Promise<{ id: string }> };

const presenceSchema = z.object({
	clientId: z.string().trim().min(1).max(64),
	selectedNodeId: z.string().trim().min(1).max(64).nullable().optional(),
});

/** Heartbeat: who is online on this map and which node they have selected. */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const originError = requireMindMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const state = await loadMindMap(env, auth.user, id);
	if (!state) return NextResponse.json({ error: "Mind map not found" }, { status: 404 });

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = presenceSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid presence payload" }, { status: 400 });

	await heartbeatMindPresence(
		env,
		id,
		auth.user,
		parsed.data.clientId,
		parsed.data.selectedNodeId ?? null,
	);
	const presence = await listMindPresence(env, id).catch(() => []);
	return NextResponse.json({ presence }, { headers: { "Cache-Control": "no-store" } });
}
