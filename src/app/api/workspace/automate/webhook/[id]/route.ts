import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { getEnv } from "@/lib/cloudflare";
import { readRawBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { hashWebhookToken, startFlowRun, timingSafeEqualHex } from "@/lib/automate/service";
import { ensureAutomateTables, getFlowRow } from "@/lib/automate/store";

type Params = { params: Promise<{ id: string }> };

/**
 * Public webhook trigger: POST /api/workspace/automate/webhook/<flowId>
 * Authenticated by the flow's secret token — `Authorization: Bearer <token>`,
 * `X-Automate-Token: <token>` or `?token=<token>`. Only the token's SHA-256
 * hash is stored and compared in constant time, which is why there is no
 * HMAC signature mode: verifying one would require keeping the secret itself
 * at rest. Send an `Idempotency-Key` header to make retries dedupe.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	if (!(await isWorkspaceModuleEnabled(env.DB, "automate"))) {
		return NextResponse.json({ error: "OpenAutomate module is disabled" }, { status: 403 });
	}
	await ensureAutomateTables(env.DB);
	const flow = await getFlowRow(env.DB, id);
	// One generic refusal for unknown flow, wrong trigger, disabled flow and
	// bad token alike, so the endpoint cannot be used to probe flow ids.
	const refuse = () => NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	if (!flow || flow.trigger_type !== "webhook" || !flow.enabled || !flow.webhook_token_hash) return refuse();

	if (env.LOGIN_RATE_LIMIT) {
		try {
			const limited = await env.LOGIN_RATE_LIMIT.limit({
				key: `automate-webhook:${id}:${getClientIp(request) ?? "unknown"}`,
			});
			if (!limited.success) {
				return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "60" } });
			}
		} catch {
			// Fails open like form submissions when no limiter is bound.
		}
	}

	const url = new URL(request.url);
	const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
	const token = bearer || request.headers.get("x-automate-token") || url.searchParams.get("token") || "";
	if (!token) return refuse();
	const presented = await hashWebhookToken(token);
	if (!timingSafeEqualHex(presented, flow.webhook_token_hash)) return refuse();

	let raw: ArrayBuffer;
	try {
		raw = await readRawBody(request, 256 * 1024);
	} catch {
		return NextResponse.json({ error: "Body too large" }, { status: 413 });
	}
	const bodyText = new TextDecoder().decode(raw);
	let payload: unknown = null;
	try {
		payload = bodyText ? JSON.parse(bodyText) : null;
	} catch {
		payload = null;
	}
	const idempotencyKey = request.headers.get("idempotency-key") || request.headers.get("x-request-id");
	const result = await startFlowRun(env, flow, {
		triggerKey: idempotencyKey ? `webhook:${idempotencyKey.slice(0, 150)}` : `webhook:${newId("t")}`,
		trigger: {
			payload,
			payloadJson: payload === null ? "" : JSON.stringify(payload).slice(0, 20_000),
			bodyText: bodyText.slice(0, 20_000),
			receivedAt: new Date().toISOString(),
		},
	});
	if (!result.ok) {
		return NextResponse.json({ ok: true, deduplicated: result.reason === "duplicate trigger" }, { status: 202 });
	}
	return NextResponse.json({ ok: true, runId: result.runId, status: result.status }, { status: 202 });
}
