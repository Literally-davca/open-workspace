import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	convertBranchToDoc,
	convertBranchToTasks,
	loadMindMap,
	requireMindMutationOrigin,
	requireMindUser,
} from "@/lib/mind/server";

type Params = { params: Promise<{ id: string }> };

const convertSchema = z.object({
	target: z.enum(["tasks", "doc"]),
	nodeId: z.string().trim().min(1).max(64),
});

/** Convert a branch into OpenTasks tasks or an OpenDocs document. */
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
	const parsed = convertSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid convert payload" }, { status: 400 });

	// Converting reads the branch; the target module's own gate inside the
	// helpers decides whether tasks/docs may be created at all.
	const result =
		parsed.data.target === "tasks"
			? await convertBranchToTasks(env, auth.user, state, parsed.data.nodeId)
			: await convertBranchToDoc(env, auth.user, state, parsed.data.nodeId);
	if ("error" in result) return result.error;
	return NextResponse.json({ ok: true, ...result }, { status: 201 });
}
