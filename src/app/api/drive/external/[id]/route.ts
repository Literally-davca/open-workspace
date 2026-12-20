import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { removeMount, testMount, updateMount } from "@/lib/external-storage/service";
import { readJsonBody } from "@/lib/http/request";
import { externalErrorResponse } from "../route";

const noStore = { headers: { "Cache-Control": "no-store" } };
type Params = { params: Promise<{ id: string }> };

/** Test the connection to this mount (lists its root). */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		return Response.json(await testMount(env, session.user, (await params).id), noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Edit a mount (creator or admin). Empty credential fields keep stored secrets. */
export async function PATCH(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const mount = await updateMount(env, session.user, (await params).id, await readJsonBody(request, 64 * 1024).catch(() => null));
		return Response.json({ mount }, noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Disconnect a mount (creator or admin). Files in the storage itself are untouched. */
export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		await removeMount(env, session.user, (await params).id);
		return Response.json({ ok: true }, noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}
