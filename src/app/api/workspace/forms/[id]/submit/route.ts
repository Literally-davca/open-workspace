import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { ensureFormsTables, validateFormSubmission, type FormField } from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	const { id } = await params;
	await ensureFormsTables(env.DB);

	const form = await env.DB
		.prepare(`SELECT id, fields_json, accepting_responses FROM ep_forms WHERE id = ?`)
		.bind(id)
		.first<{ id: string; fields_json: string; accepting_responses: number }>();

	if (!form) {
		return NextResponse.json({ error: "Form not found" }, { status: 404 });
	}
	if (!form.accepting_responses) {
		return NextResponse.json({ error: "This form is no longer accepting responses." }, { status: 403 });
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

	const respondentEmail = typeof body.email === "string" && body.email.trim() ? body.email.trim().slice(0, 200) : null;
	const responseId = newId("fresp");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_form_responses (id, form_id, respondent_email, answers_json, submitted_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(responseId, id, respondentEmail, JSON.stringify(validation.cleaned), now)
		.run();

	return NextResponse.json({ ok: true, id: responseId, submittedAt: now }, { status: 201 });
}
