import { estimateRagSelection } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession, readSelection } from "../utils";

/** Size/cost estimate shown before the user confirms indexing a selection. */
export async function POST(request: Request) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	const itemIds = await readSelection(request);
	if (!itemIds) return Response.json({ error: "Choose at least one file or folder" }, { status: 400, ...noStore });
	try {
		return Response.json(await estimateRagSelection(env, user, itemIds), noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
