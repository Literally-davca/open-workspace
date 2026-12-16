import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import {
	AUTOMATE_MAX_FLOWS_PER_USER,
	validateDefinition,
} from "@/lib/automate/definition";
import { NO_STORE, checkMutationOrigin, requireAutomateUser } from "@/lib/automate/http";
import { generateWebhookToken, hashWebhookToken } from "@/lib/automate/service";
import {
	countFlowsForOwner,
	getFlowRow,
	insertFlow,
	listFlowsForUser,
	listPendingApprovals,
	serializeFlow,
	setFlowSharesByEmail,
	updateFlow,
} from "@/lib/automate/store";

/** The caller's flows (own + shared read-only) and their pending approvals. */
export async function GET(request: Request) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const user = auth.user!;
	const [flows, approvals] = await Promise.all([
		listFlowsForUser(auth.env.DB, user.id),
		listPendingApprovals(auth.env.DB, user.id),
	]);
	return NextResponse.json(
		{
			flows,
			meId: user.id,
			approvals: approvals.map((approval) => ({
				id: approval.id,
				runId: approval.run_id,
				flowId: approval.flow_id,
				flowName: approval.flow_name,
				stepId: approval.step_id,
				approverId: approval.approver_id,
				title: approval.title,
				details: approval.details,
				expiresAt: Number(approval.expires_at),
				createdAt: Number(approval.created_at),
			})),
		},
		NO_STORE,
	);
}

/**
 * Creates a flow. New flows start disabled unless the owner explicitly asks
 * to enable; a webhook flow gets its secret token here, returned exactly
 * once (only its SHA-256 hash is stored).
 */
export async function POST(request: Request) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const user = auth.user!;

	let body: { name?: unknown; description?: unknown; enabled?: unknown; definition?: unknown; sharedWithEmails?: unknown };
	try {
		body = await readJsonBody(request, 128 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
	if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });
	const validated = validateDefinition(body.definition);
	if (!validated.ok) return NextResponse.json({ error: validated.errors.join("; "), errors: validated.errors }, { status: 400 });
	if ((await countFlowsForOwner(auth.env.DB, user.id)) >= AUTOMATE_MAX_FLOWS_PER_USER) {
		return NextResponse.json({ error: `At most ${AUTOMATE_MAX_FLOWS_PER_USER} flows per user` }, { status: 400 });
	}

	const flowId = await insertFlow(auth.env.DB, {
		ownerId: user.id,
		name,
		description: typeof body.description === "string" ? body.description.trim().slice(0, 1_000) : "",
		enabled: body.enabled === true,
		definition: validated.definition,
	});

	let webhookToken: string | undefined;
	if (validated.definition.trigger.type === "webhook") {
		webhookToken = generateWebhookToken();
		await updateFlow(auth.env.DB, flowId, { webhookTokenHash: await hashWebhookToken(webhookToken) });
	}
	await setFlowSharesByEmail(auth.env.DB, flowId, user.id, body.sharedWithEmails);

	const row = await getFlowRow(auth.env.DB, flowId);
	return NextResponse.json(
		{ flow: row ? serializeFlow(row) : null, ...(webhookToken ? { webhookToken } : {}) },
		{ status: 201, ...NO_STORE },
	);
}

