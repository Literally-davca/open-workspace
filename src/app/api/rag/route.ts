import { ragStatus } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession } from "./utils";

/** Index status for Settings → AI documents: policy, consent, sources, totals. */
export async function GET(request: Request) {
	const { env, user, error } = await ragSession(request);
	if (error || !user) return error;
	try {
		return Response.json(await ragStatus(env, user), noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
