import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { NO_STORE, checkMutationOrigin, requireAutomateUser } from "@/lib/automate/http";
import { decideFlowApproval } from "@/lib/automate/service";
import { listPendingApprovals } from "@/lib/automate/store";

/** Pending approvals where the caller is the approver or the flow owner. */
export async function GET(request: Request) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const approvals = await listPendingApprovals(auth.env.DB, auth.user!.id);
	return NextResponse.json(
		{
			approvals: approvals.map((approval) => ({
				id: approval.id,
				runId: approval.run_id,
				flowId: approval.flow_id,
				flowName: approval.flow_name,
				stepId: approval.step_id,
				title: approval.title,
				details: approval.details,
				expiresAt: Number(approval.expires_at),
				createdAt: Number(approval.created_at),
			})),
		},
		NO_STORE,
	);
}

/** Approve or reject; the paused run resumes (or ends) immediately. */
export async function POST(request: Request) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let body: { approvalId?: unknown; decision?: unknown; note?: unknown };
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const approvalId = typeof body.approvalId === "string" ? body.approvalId : "";
	const decision = body.decision === "approved" || body.decision === "rejected" ? body.decision : null;
	if (!approvalId || !decision) return NextResponse.json({ error: "approvalId and decision are required" }, { status: 400 });
	const result = await decideFlowApproval(
		auth.env,
		approvalId,
		auth.user!.id,
		decision,
		typeof body.note === "string" ? body.note : undefined,
	);
	if (!result.ok) return NextResponse.json({ error: result.error }, { status: 403 });
	return NextResponse.json({ ok: true, status: result.status }, NO_STORE);
}
