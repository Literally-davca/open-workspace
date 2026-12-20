import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { ExternalStorageError } from "@/lib/external-storage/core";
import { createMount, listMountsForUser } from "@/lib/external-storage/service";
import { readJsonBody } from "@/lib/http/request";

const noStore = { headers: { "Cache-Control": "no-store" } };

export function externalErrorResponse(error: unknown): Response {
	if (error instanceof ExternalStorageError) {
		return Response.json({ error: error.message }, { status: error.status, ...noStore });
	}
	const status = (error as { status?: unknown })?.status;
	if (typeof status === "number") {
		return Response.json({ error: error instanceof Error ? error.message : "External storage error" }, { status, ...noStore });
	}
	console.error("External storage request failed", error);
	return Response.json({ error: "External storage request failed" }, { status: 502, ...noStore });
}

/** Mounts visible to the user (own + admin-published) and whether they may add one. */
export async function GET(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	try {
		return Response.json(await listMountsForUser(env, session.user), noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Connect a new external storage (admin, or users when the admin allows it). */
export async function POST(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const mount = await createMount(env, session.user, await readJsonBody(request, 64 * 1024).catch(() => null));
		return Response.json({ mount }, { status: 201, ...noStore });
	} catch (error) {
		return externalErrorResponse(error);
	}
}
