import { z } from "zod";
import { readJsonBody } from "@/lib/http/request";
import { indexRagSelection, ragStatus } from "@/lib/rag/service";
import { noStore, ragFailure, ragSession, selectionSchema } from "../utils";

const schema = selectionSchema.extend({ consent: z.boolean().default(false) });

/** Opt-in: index exactly the selected files/folders (consent recorded when given). */
export async function POST(request: Request) {
	const { env, user, error } = await ragSession(request, true);
	if (error || !user) return error;
	const parsed = schema.safeParse(await readJsonBody(request, 16 * 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Choose at least one file or folder" }, { status: 400, ...noStore });
	try {
		const outcome = await indexRagSelection(env, user, parsed.data.itemIds, parsed.data.consent);
		return Response.json({ ...outcome, status: await ragStatus(env, user) }, noStore);
	} catch (failure) {
		return ragFailure(failure);
	}
}
