import { z } from "zod";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { RagError } from "@/lib/rag/service";

/** Session + origin gate shared by the document-index routes. */
export async function ragSession(request: Request, mutation = false) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return { env, user: null, error: session.error as Response };
	if (mutation && !hasValidSessionMutationOrigin(request)) {
		return { env, user: null, error: Response.json({ error: "Invalid origin" }, { status: 403 }) };
	}
	return { env, user: session.user, error: null };
}

export const noStore = { headers: { "Cache-Control": "no-store" } };

export function ragFailure(error: unknown): Response {
	if (error instanceof RagError) return Response.json({ error: error.message }, { status: error.status, ...noStore });
	console.error("rag route failed", error);
	return Response.json({ error: "Document index request failed" }, { status: 500, ...noStore });
}

export const selectionSchema = z.object({ itemIds: z.array(z.string().min(1).max(191)).min(1).max(100) });

export async function readSelection(request: Request) {
	const body = await readJsonBody(request, 16 * 1024).catch(() => null);
	const parsed = selectionSchema.safeParse(body);
	return parsed.success ? parsed.data.itemIds : null;
}
