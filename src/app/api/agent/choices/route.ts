import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { answerChoice, cancelChoice, listPendingChoices } from "@/lib/agent/choices";

/*
 * Interactive choices: the panel lists what the assistant is waiting on and
 * posts the user's pick. The server validates the option against what was
 * offered, the owner, the expiry and that it is still unanswered, and audits
 * the answer (see src/lib/agent/choices.ts).
 */

const schema = z.object({
	choiceId: z.string().min(1).max(200),
	optionId: z.string().min(1).max(200).optional(),
	cancel: z.boolean().optional(),
}).refine((value) => value.cancel || !!value.optionId, "optionId is required");

export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	const conversationId = new URL(request.url).searchParams.get("conversationId") ?? undefined;
	const choices = await listPendingChoices(env.DB, user.id, conversationId);
	return Response.json({ choices: choices.map(({ userId: _userId, ...choice }) => choice) });
}

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = schema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
	try {
		const choice = parsed.data.cancel
			? await cancelChoice(env.DB, user.id, parsed.data.choiceId)
			: await answerChoice(env.DB, user.id, parsed.data.choiceId, parsed.data.optionId!);
		const { userId: _userId, ...rest } = choice;
		return Response.json({ choice: rest });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not answer" }, { status: 409 });
	}
}
