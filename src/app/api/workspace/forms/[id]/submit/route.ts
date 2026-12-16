import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { ensureFormsTables, isValidRespondentEmail, validateFormSubmission, type FormField } from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { dispatchFormTrigger } from "@/lib/automate/service";

type Params = { params: Promise<{ id: string }> };

/**
 * Public submissions are unauthenticated, so each form gets a per-client
 * budget on the login limiter (20/min) under its own key. Like sign-in this
 * fails open when no limiter is bound, so forms keep working on runtimes
 * without one.
 */
async function allowFormSubmission(env: CloudflareEnv, request: Request, formId: string): Promise<boolean> {
	if (!env.LOGIN_RATE_LIMIT) return true;
	try {
		return (await env.LOGIN_RATE_LIMIT.limit({ key: `form-submit:${formId}:${getClientIp(request) ?? "unknown"}` })).success;
	} catch (error) {
		console.warn("Form submission rate limiter unavailable", error);
		return true;
	}
}

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	const { id } = await params;
	await ensureFormsTables(env.DB);

	const form = await env.DB
		.prepare(`SELECT id, owner_id, title, fields_json, accepting_responses FROM ep_forms WHERE id = ?`)
		.bind(id)
		.first<{ id: string; owner_id: string; title: string; fields_json: string; accepting_responses: number }>();

	if (!form) {
		return NextResponse.json({ error: "Form not found" }, { status: 404 });
	}
	if (!form.accepting_responses) {
		return NextResponse.json({ error: "This form is no longer accepting responses." }, { status: 403 });
	}
	// After the lookup, so only real form ids ever become limiter keys.
	if (!(await allowFormSubmission(env, request, id))) {
		return NextResponse.json({ error: "Too many submissions. Please try again later." }, { status: 429, headers: { "Retry-After": "60" } });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 128 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const body = (raw ?? {}) as { answers?: Record<string, unknown>; email?: unknown };
	const fields = JSON.parse(form.fields_json || "[]") as FormField[];
	const validation = validateFormSubmission(fields, body.answers ?? {});
	if (!validation.ok) {
		return NextResponse.json({ error: validation.error }, { status: 400 });
	}

	let respondentEmail: string | null = null;
	if (body.email !== undefined && body.email !== null && !(typeof body.email === "string" && !body.email.trim())) {
		if (typeof body.email !== "string" || !isValidRespondentEmail(body.email.trim())) {
			return NextResponse.json({ error: "A valid email address is required." }, { status: 400 });
		}
		respondentEmail = body.email.trim();
	}
	const responseId = newId("fresp");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_form_responses (id, form_id, respondent_email, answers_json, submitted_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(responseId, id, respondentEmail, JSON.stringify(validation.cleaned), now)
		.run();

	// OpenAutomate flows of the form owner (never blocks the submission).
	await dispatchFormTrigger(env, {
		formId: id,
		formTitle: form.title,
		ownerId: form.owner_id,
		responseId,
		respondentEmail,
		answers: validation.cleaned,
	});

	return NextResponse.json({ ok: true, id: responseId, submittedAt: now }, { status: 201 });
}
