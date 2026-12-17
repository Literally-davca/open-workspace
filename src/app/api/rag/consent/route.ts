import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { ragStatus, recordRagConsent, revokeRagConsent } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession } from "../utils";

const schema = z.object({ consent: z.boolean() });

/** Grant consent, or revoke it — revoking deletes the user's whole index. */
export async function PUT(request: Request) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	const parsed = schema.safeParse(await readJsonBody(request, 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid consent value" }, { status: 400, ...noStore });
	try {
		if (parsed.data.consent) await recordRagConsent(env.DB, user.id);
		else await revokeRagConsent(env.DB, user.id);
		return Response.json(await ragStatus(env, user), noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
