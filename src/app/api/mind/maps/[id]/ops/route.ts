import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { validateMindOp } from "@/lib/mind/model";
import {
	appendMindOps,
	listMindOpsSince,
	loadMindMap,
	requireMindMutationOrigin,
	requireMindUser,
	type MindOpEnvelope,
} from "@/lib/mind/server";

type Params = { params: Promise<{ id: string }> };

const opsSchema = z.object({
	ops: z
		.array(
			z.object({
				opId: z.string().trim().min(1).max(128),
				baseSeq: z.number().int().min(0).optional(),
				op: z.unknown(),
			}),
		)
		.min(1)
		.max(100),
});

/** Catch-up: ops after ?since=<seq>, or {resync:true} when too far behind. */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const { id } = await params;
	const state = await loadMindMap(env, auth.user, id);
	if (!state) return NextResponse.json({ error: "Mind map not found" }, { status: 404 });
	const sinceParam = Number(new URL(request.url).searchParams.get("since"));
	const since = Number.isFinite(sinceParam) && sinceParam >= 0 ? Math.floor(sinceParam) : state.seq;
	const ops = await listMindOpsSince(env, id, since, state.seq);
	if (ops === null) {
		return NextResponse.json(
			{ resync: true, doc: state.doc, seq: state.seq },
			{ headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.json(
		{ ops, seq: state.seq },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

/** Submit ops. Server sequences them; same-node conflicts are last-write-wins and reported. */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const originError = requireMindMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const state = await loadMindMap(env, auth.user, id);
	if (!state) return NextResponse.json({ error: "Mind map not found" }, { status: 404 });
	if (!state.canWrite) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 512 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = opsSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid ops payload" }, { status: 400 });

	const envelopes: MindOpEnvelope[] = [];
	for (const entry of parsed.data.ops) {
		const op = validateMindOp(entry.op);
		if (!op) return NextResponse.json({ error: "Invalid mind op" }, { status: 400 });
		envelopes.push({ opId: entry.opId, op, baseSeq: entry.baseSeq });
	}

	const result = await appendMindOps(env, state.item, auth.user, envelopes);
	if (!result) {
		return NextResponse.json(
			{ error: "The map is being edited by someone else; retry.", code: "busy" },
			{ status: 409 },
		);
	}
	return NextResponse.json({
		seq: result.seq,
		applied: result.applied,
		conflicts: result.conflicts,
	});
}
