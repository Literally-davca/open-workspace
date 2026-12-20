import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { normalizeDriveName } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { mindDisplayName, mindFileName } from "@/lib/mind/model";
import {
	appendMindOps,
	listMindPresence,
	loadMindMap,
	requireMindMutationOrigin,
	requireMindUser,
} from "@/lib/mind/server";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const { id } = await params;
	const state = await loadMindMap(env, auth.user, id);
	if (!state) return NextResponse.json({ error: "Mind map not found" }, { status: 404 });
	const presence = await listMindPresence(env, id).catch(() => []);
	return NextResponse.json(
		{
			map: {
				id: state.item.id,
				name: state.item.name,
				title: state.doc.title,
				parentId: state.item.parentId,
				ownerId: state.item.ownerId,
				role: state.role,
				canWrite: state.canWrite,
				updatedAt: state.item.updatedAt.toISOString(),
			},
			doc: state.doc,
			seq: state.seq,
			presence,
			self: { userId: auth.user.id, name: auth.user.name || auth.user.email },
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const renameSchema = z.object({ title: z.string().trim().min(1).max(200) });

/** Rename: doc title (via op, so peers see it) + Drive file name. */
export async function PUT(request: Request, { params }: Params) {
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
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = renameSchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "Invalid rename payload" }, { status: 400 });

	const title = mindDisplayName(parsed.data.title);
	const result = await appendMindOps(env, state.item, auth.user, [
		{ opId: `rename_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`, op: { type: "setTitle", title }, baseSeq: state.seq },
	]);
	const name = normalizeDriveName(mindFileName(title)) ?? state.item.name;
	await getDb(env)
		.update(driveItems)
		.set({ name, updatedAt: new Date() })
		.where(eq(driveItems.id, id))
		.catch(() => undefined);
	// The file rename bumped updatedAt without a revision change; record the
	// new name's revision baseline so it is not mistaken for an external edit.
	await env.DB
		.prepare(`UPDATE ep_mind_maps SET updated_at = ? WHERE file_id = ?`)
		.bind(Date.now(), id)
		.run()
		.catch(() => undefined);
	return NextResponse.json({ ok: true, title, name, seq: result?.seq ?? state.seq });
}
