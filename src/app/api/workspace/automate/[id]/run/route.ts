import { NextResponse } from "next/server";
import { NO_STORE, checkMutationOrigin, requireAutomateUser } from "@/lib/automate/http";
import { runFlowManually } from "@/lib/automate/service";
import { getRunRow, serializeRun } from "@/lib/automate/store";

type Params = { params: Promise<{ id: string }> };

/** Manual/test run by the owner; works while the flow is disabled. */
export async function POST(request: Request, { params }: Params) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const result = await runFlowManually(auth.env, id, auth.user!.id);
	if (!result.ok) {
		const status = result.reason === "flow not found" ? 404 : 400;
		return NextResponse.json({ error: result.reason }, { status });
	}
	const run = await getRunRow(auth.env.DB, result.runId);
	return NextResponse.json({ runId: result.runId, status: result.status, run: run ? serializeRun(run) : null }, NO_STORE);
}
