import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import {
	ensureFormsTables,
	gradeVisibleToRespondent,
	parseFormSettings,
	type FormField,
	type ResponseGrade,
} from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

/**
 * A respondent's own result, fetched with the token issued at submit time
 * (only its SHA-256 hash is stored). The grade is returned only when the
 * form's release mode allows it; otherwise the caller learns it is pending.
 */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	const { id } = await params;
	const token = new URL(request.url).searchParams.get("token") ?? "";
	if (!token || token.length > 200) return NextResponse.json({ error: "Result not found" }, { status: 404 });
	await ensureFormsTables(env.DB);
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
	const row = await env.DB
		.prepare(
			`SELECT r.id, r.grade_json, r.submitted_at, f.title, f.fields_json, f.settings_json
			 FROM ep_form_responses r INNER JOIN ep_forms f ON f.id = r.form_id
			 WHERE r.form_id = ? AND r.result_token_hash = ? AND f.trashed_at IS NULL LIMIT 1`,
		)
		.bind(id, hash)
		.first<{
			id: string;
			grade_json: string | null;
			submitted_at: number;
			title: string;
			fields_json: string;
			settings_json: string | null;
		}>();
	if (!row) return NextResponse.json({ error: "Result not found" }, { status: 404 });
	const settings = parseFormSettings(row.settings_json);
	const grade = row.grade_json ? (JSON.parse(row.grade_json) as ResponseGrade) : null;
	const visible = gradeVisibleToRespondent(settings, grade);
	const labels = new Map(
		(JSON.parse(row.fields_json || "[]") as FormField[]).map((field) => [field.id, field.label]),
	);
	return NextResponse.json(
		{
			formTitle: row.title,
			submittedAt: Number(row.submitted_at),
			quiz: settings.quizEnabled,
			pending: settings.quizEnabled && !visible,
			grade: visible && grade
				? { ...grade, fields: grade.fields.map((f) => ({ ...f, label: labels.get(f.fieldId) ?? f.fieldId })) }
				: null,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
