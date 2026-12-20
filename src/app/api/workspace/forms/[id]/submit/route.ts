import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import {
	decodeFileAnswer,
	ensureFormsTables,
	gradeFormResponse,
	gradeVisibleToRespondent,
	isValidRespondentEmail,
	parseFormSettings,
	validateFormSubmission,
	type FormField,
} from "@/lib/workspace/forms";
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
		.prepare(`SELECT id, owner_id, title, fields_json, accepting_responses, settings_json FROM ep_forms WHERE id = ? AND trashed_at IS NULL`)
		.bind(id)
		.first<{ id: string; owner_id: string; title: string; fields_json: string; accepting_responses: number; settings_json: string | null }>();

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
	const settings = parseFormSettings(form.settings_json);

	// Claim uploaded files: each reference must be an unclaimed upload made
	// for this form and question, so answers cannot point at arbitrary files.
	// Pre-check every claim first so a bad reference cannot leave earlier
	// files claimed by a response that never gets created.
	for (const field of fields) {
		if (field.type !== "file_upload") continue;
		for (const ref of (validation.cleaned[field.id] as string[] | undefined) ?? []) {
			const decoded = decodeFileAnswer(ref);
			if (!decoded) return NextResponse.json({ error: "Invalid file reference." }, { status: 400 });
			const claimable = await env.DB
				.prepare(
					`SELECT id FROM ep_form_uploads
					 WHERE id = ? AND form_id = ? AND field_id = ? AND drive_item_id = ? AND claimed_response_id IS NULL LIMIT 1`,
				)
				.bind(decoded.uploadId, id, field.id, decoded.driveItemId)
				.first()
				.catch(() => null);
			if (!claimable) {
				return NextResponse.json({ error: "An uploaded file could not be attached. Please upload it again." }, { status: 400 });
			}
		}
	}
	for (const field of fields) {
		if (field.type !== "file_upload") continue;
		const refs = (validation.cleaned[field.id] as string[] | undefined) ?? [];
		for (const ref of refs) {
			const decoded = decodeFileAnswer(ref);
			if (!decoded) return NextResponse.json({ error: "Invalid file reference." }, { status: 400 });
			const claim = await env.DB
				.prepare(
					`UPDATE ep_form_uploads SET claimed_response_id = ?
					 WHERE id = ? AND form_id = ? AND field_id = ? AND drive_item_id = ? AND claimed_response_id IS NULL`,
				)
				.bind(responseId, decoded.uploadId, id, field.id, decoded.driveItemId)
				.run()
				.catch(() => null);
			const changed = Number((claim as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);
			if (!claim || changed === 0) {
				return NextResponse.json({ error: "An uploaded file could not be attached. Please upload it again." }, { status: 400 });
			}
		}
	}

	const grade = settings.quizEnabled ? gradeFormResponse(fields, validation.cleaned, {}, now) : null;
	if (grade && settings.releaseResults === "immediately" && !grade.pendingManual) {
		grade.releasedAt = now;
	}
	// The respondent keeps this token to fetch a later-released result; only
	// its hash is stored.
	const resultToken = newId("frt") + newId();
	const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(resultToken));
	const resultTokenHash = Array.from(new Uint8Array(tokenDigest), (b) => b.toString(16).padStart(2, "0")).join("");
	await env.DB
		.prepare(
			`INSERT INTO ep_form_responses (id, form_id, respondent_email, answers_json, grade_json, result_token_hash, submitted_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			responseId,
			id,
			respondentEmail,
			JSON.stringify(validation.cleaned),
			grade ? JSON.stringify(grade) : null,
			resultTokenHash,
			now,
		)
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

	const visible = gradeVisibleToRespondent(settings, grade);
	return NextResponse.json(
		{
			ok: true,
			id: responseId,
			submittedAt: now,
			resultToken,
			quiz: settings.quizEnabled,
			grade: visible ? grade : null,
			resultPending: settings.quizEnabled && !visible,
		},
		{ status: 201 },
	);
}
