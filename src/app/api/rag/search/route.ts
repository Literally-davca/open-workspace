import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { searchRagDocuments } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession } from "../utils";

const schema = z.object({ query: z.string().min(2).max(500), limit: z.number().int().min(6).max(10).optional() });

/** The same hybrid search the assistant tool runs, for testing from settings. */
export async function POST(request: Request) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	const parsed = schema.safeParse(await readJsonBody(request, 4 * 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Enter a search query" }, { status: 400, ...noStore });
	try {
		return Response.json(await searchRagDocuments(env, user, parsed.data.query, parsed.data.limit), noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
