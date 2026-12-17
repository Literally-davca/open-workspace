import { ragStatus, removeRagSource } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession } from "../../utils";

/** Remove one opted-in source; files no other source covers leave the index. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	try {
		await removeRagSource(env, user, (await context.params).id);
		return Response.json(await ragStatus(env, user), noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
