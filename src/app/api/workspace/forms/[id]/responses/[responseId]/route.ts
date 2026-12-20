import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import {
	ensureFormsTables,
	gradeFormResponse,
	parseFormSettings,
	type FormField,
	type ResponseGrade,
} from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string; responseId: string }> };

const gradeSchema = z.object({
	scores: z
		.record(
			z.string().min(1).max(64),
			z.object({ earned: z.number().min(0).max(1000), feedback: z.string().max(1000).optional() }),
		)
		.optional(),
	release: z.boolean().optional(),
});

/**
 * Manual grading of one response (owner only): scores for open/file
 * questions — or overrides of auto scores — are merged into the stored
 * grade, and `release: true` publishes the result to the respondent.
 */
export async function PUT(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { id, responseId } = await params;
	await ensureFormsTables(env.DB);
	const form = await env.DB
		.prepare(`SELECT owner_id, fields_json, settings_json FROM ep_forms WHERE id = ? AND trashed_at IS NULL LIMIT 1`)
		.bind(id)
		.first<{ owner_id: string; fields_json: string; settings_json: string | null }>();
	if (!form) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (form.owner_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	const settings = parseFormSettings(form.settings_json);
	if (!settings.quizEnabled) return NextResponse.json({ error: "This form is not a quiz" }, { status: 400 });

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = gradeSchema.safeParse(raw ?? {});
	if (!parsed.success) return NextResponse.json({ error: "Invalid grading payload" }, { status: 400 });

	const response = await env.DB
		.prepare(`SELECT answers_json, grade_json FROM ep_form_responses WHERE id = ? AND form_id = ? LIMIT 1`)
		.bind(responseId, id)
		.first<{ answers_json: string; grade_json: string | null }>();
	if (!response) return NextResponse.json({ error: "Response not found" }, { status: 404 });

	const fields = JSON.parse(form.fields_json || "[]") as FormField[];
	const answers = JSON.parse(response.answers_json || "{}") as Record<string, string | string[]>;
	const previous = response.grade_json ? (JSON.parse(response.grade_json) as ResponseGrade) : null;
	// Keep earlier manual decisions unless this request replaces them.
	const manualScores: Record<string, { earned: number; feedback?: string }> = {};
	for (const fieldGrade of previous?.fields ?? []) {
		if (fieldGrade.status === "manual") {
			manualScores[fieldGrade.fieldId] = { earned: fieldGrade.earned, feedback: fieldGrade.feedback };
		}
	}
	Object.assign(manualScores, parsed.data.scores ?? {});
	const grade = gradeFormResponse(fields, answers, manualScores);
	grade.releasedAt = parsed.data.release ? Date.now() : (previous?.releasedAt ?? null);
	await env.DB
		.prepare(`UPDATE ep_form_responses SET grade_json = ? WHERE id = ? AND form_id = ?`)
		.bind(JSON.stringify(grade), responseId, id)
		.run();
	return NextResponse.json({ ok: true, grade });
}
