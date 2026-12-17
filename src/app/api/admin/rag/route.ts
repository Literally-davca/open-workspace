import { z } from "zod";
import { requireSessionUser } from "@/lib/api/auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { getRagPolicy, purgeAllRagIndexes, saveRagPolicy } from "@/lib/rag/store";

const noStore = { headers: { "Cache-Control": "no-store" } };

const policySchema = z.object({
	enabled: z.boolean().optional(),
	allowSharedFiles: z.boolean().optional(),
	requireConsent: z.boolean().optional(),
	embeddingMode: z.enum(["local", "bm25"]).optional(),
	maxFilesPerUser: z.number().int().min(1).max(2000).optional(),
	maxTotalBytes: z.number().int().min(1024 * 1024).max(2 * 1024 * 1024 * 1024).optional(),
	maxChunksPerQuery: z.number().int().min(6).max(10).optional(),
	maxPromptTokens: z.number().int().min(800).max(8000).optional(),
	/** Also delete every user's index (e.g. when switching the feature off for good). */
	purge: z.boolean().optional(),
});

async function authorize(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return { env, error: session.error as Response };
	if (!isPrimaryAdmin(session.user)) return { env, error: Response.json({ error: "Forbidden" }, { status: 403 }) };
	return { env, error: null };
}

/** Admin policy for document context chat (RAG). */
export async function GET(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	return Response.json({ policy: await getRagPolicy(env.DB) }, noStore);
}

export async function PUT(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = policySchema.safeParse(await readJsonBody(request, 4 * 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid document search policy" }, { status: 400, ...noStore });
	const { purge, ...policy } = parsed.data;
	const saved = await saveRagPolicy(env.DB, policy);
	if (purge) await purgeAllRagIndexes(env.DB);
	return Response.json({ policy: saved, purged: Boolean(purge) }, noStore);
}
