import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { canEditFlow, canViewFlow, validateDefinition } from "@/lib/automate/definition";
import { NO_STORE, checkMutationOrigin, requireAutomateUser } from "@/lib/automate/http";
import { generateWebhookToken, hashWebhookToken } from "@/lib/automate/service";
import {
	deleteFlow,
	getFlowRow,
	listRuns,
	listSharedViewerIds,
	serializeFlow,
	setFlowSharesByEmail,
	updateFlow,
} from "@/lib/automate/store";

type Params = { params: Promise<{ id: string }> };

async function loadVisibleFlow(db: CloudflareEnv["DB"], flowId: string, userId: string) {
	const row = await getFlowRow(db, flowId);
	if (!row) return null;
	const sharedViewerIds = await listSharedViewerIds(db, flowId);
	if (!canViewFlow({ ownerId: row.owner_id, sharedViewerIds }, userId)) return null;
	return { row, sharedViewerIds, editable: canEditFlow({ ownerId: row.owner_id, sharedViewerIds }, userId) };
}

export async function GET(request: Request, { params }: Params) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const { id } = await params;
	const loaded = await loadVisibleFlow(auth.env.DB, id, auth.user!.id);
	if (!loaded) return NextResponse.json({ error: "Flow not found" }, { status: 404 });
	const runs = await listRuns(auth.env.DB, id, 50, !loaded.editable);
	return NextResponse.json(
		{ flow: serializeFlow(loaded.row, loaded.sharedViewerIds, !loaded.editable), editable: loaded.editable, runs },
		NO_STORE,
	);
}

/**
 * Owner-only update: name, description, enabled, definition, shares, and
 * webhook token rotation (`rotateWebhookToken: true` returns the new token
 * once). Switching a flow to the webhook trigger mints a token if it has none.
 */
export async function PATCH(request: Request, { params }: Params) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const loaded = await loadVisibleFlow(auth.env.DB, id, auth.user!.id);
	if (!loaded) return NextResponse.json({ error: "Flow not found" }, { status: 404 });
	if (!loaded.editable) return NextResponse.json({ error: "Only the owner can edit this flow" }, { status: 403 });

	let body: {
		name?: unknown; description?: unknown; enabled?: unknown; definition?: unknown;
		sharedWithEmails?: unknown; rotateWebhookToken?: unknown;
	};
	try {
		body = await readJsonBody(request, 128 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const update: Parameters<typeof updateFlow>[2] = {};
	if (typeof body.name === "string") {
		const name = body.name.trim().slice(0, 120);
		if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });
		update.name = name;
	}
	if (typeof body.description === "string") update.description = body.description.trim().slice(0, 1_000);
	if (typeof body.enabled === "boolean") update.enabled = body.enabled;
	if (body.definition !== undefined) {
		const validated = validateDefinition(body.definition);
		if (!validated.ok) return NextResponse.json({ error: validated.errors.join("; "), errors: validated.errors }, { status: 400 });
		update.definition = validated.definition;
	}

	const triggerType = update.definition?.trigger.type ?? loaded.row.trigger_type;
	let webhookToken: string | undefined;
	if (triggerType === "webhook" && (body.rotateWebhookToken === true || !loaded.row.webhook_token_hash)) {
		webhookToken = generateWebhookToken();
		update.webhookTokenHash = await hashWebhookToken(webhookToken);
	}
	await updateFlow(auth.env.DB, id, update);
	if (body.sharedWithEmails !== undefined) {
		await setFlowSharesByEmail(auth.env.DB, id, auth.user!.id, body.sharedWithEmails);
	}

	const row = await getFlowRow(auth.env.DB, id);
	const sharedViewerIds = await listSharedViewerIds(auth.env.DB, id);
	return NextResponse.json(
		{ flow: row ? serializeFlow(row, sharedViewerIds) : null, ...(webhookToken ? { webhookToken } : {}) },
		NO_STORE,
	);
}

export async function DELETE(request: Request, { params }: Params) {
	const auth = await requireAutomateUser(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await params;
	const loaded = await loadVisibleFlow(auth.env.DB, id, auth.user!.id);
	if (!loaded) return NextResponse.json({ error: "Flow not found" }, { status: 404 });
	if (!loaded.editable) return NextResponse.json({ error: "Only the owner can delete this flow" }, { status: 403 });
	await deleteFlow(auth.env.DB, id);
	return NextResponse.json({ ok: true }, NO_STORE);
}
