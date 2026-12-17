import { ragStatus, reindexRagSources } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession } from "../utils";

/** Refresh every opted-in source: new and changed files in, vanished files out. */
export async function POST(request: Request) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	try {
		const outcome = await reindexRagSources(env, user);
		return Response.json({ ...outcome, status: await ragStatus(env, user) }, noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
