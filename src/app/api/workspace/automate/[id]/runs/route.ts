import { NextResponse } from "next/server";
import { canViewFlow } from "@/lib/automate/definition";
import { NO_STORE, requireAutomateUser } from "@/lib/automate/http";
import { getFlowRow, listRuns, listSharedViewerIds } from "@/lib/automate/store";

type Params = { params: Promise<{ id: string }> };

/** Run history of a flow the caller owns or may view read-only. */
export async function GET(request: Request, { params }: Params) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const { id } = await params;
	const row = await getFlowRow(auth.env.DB, id);
	if (!row) return NextResponse.json({ error: "Flow not found" }, { status: 404 });
	const sharedViewerIds = await listSharedViewerIds(auth.env.DB, id);
	if (!canViewFlow({ ownerId: row.owner_id, sharedViewerIds }, auth.user!.id)) {
		return NextResponse.json({ error: "Flow not found" }, { status: 404 });
	}
	const limit = Number(new URL(request.url).searchParams.get("limit")) || 50;
	return NextResponse.json({ runs: await listRuns(auth.env.DB, id, limit, row.owner_id !== auth.user!.id) }, NO_STORE);
}
