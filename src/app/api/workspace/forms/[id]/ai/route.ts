import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getRequestLocale } from "@/lib/i18n/server";
import { ensureFormsTables, type FormField, type FormResponseItem } from "@/lib/workspace/forms";
import { MAX_PDF_BYTES, MAX_SUMMARY_RESPONSES } from "@/lib/workspace/forms-ai";
import { FormsAiError, generateQuestionsFromPdf, summarizeFormResponses } from "@/lib/workspace/forms-ai-server";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

const ERROR_STATUS: Record<string, number> = {
	disabled: 403,
	limit_exceeded: 403,
	rate_limited: 429,
	no_text_layer: 422,
	no_responses: 400,
	not_configured: 503,
	provider_failed: 502,
	empty: 502,
};

/**
 * Forms AI (owner only):
 * - multipart {action:"questions-from-pdf", file, count} -> draft fields the
 *   owner reviews before saving (nothing is written to the form here).
 * - JSON {action:"summarize"} -> summary + cited response ids.
 */
export async function POST(request: Request, { params }: Params) {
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
	const { id } = await params;
	await ensureFormsTables(env.DB);
	const form = await env.DB
		.prepare(`SELECT owner_id, fields_json FROM ep_forms WHERE id = ? AND trashed_at IS NULL LIMIT 1`)
		.bind(id)
		.first<{ owner_id: string; fields_json: string }>();
	if (!form) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (form.owner_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	const locale = await getRequestLocale();
	const contentType = request.headers.get("content-type") ?? "";

	try {
		if (contentType.includes("multipart/form-data")) {
			const formData = await request.formData();
			if (String(formData.get("action") ?? "") !== "questions-from-pdf") {
				return NextResponse.json({ error: "Unknown action" }, { status: 400 });
			}
			const file = formData.get("file");
			if (!(file instanceof File)) return NextResponse.json({ error: "No PDF provided" }, { status: 400 });
			if (file.size > MAX_PDF_BYTES) {
				return NextResponse.json({ error: "PDF may be at most 20 MB" }, { status: 413 });
			}
			const bytes = new Uint8Array(await file.arrayBuffer());
			const isPdf = new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
			if (!isPdf) return NextResponse.json({ error: "The file is not a PDF" }, { status: 400 });
			const result = await generateQuestionsFromPdf(env, {
				userId: user.id,
				locale,
				bytes,
				count: Number(formData.get("count") ?? 5),
			});
			return NextResponse.json(result);
		}

		const body = (await request.json().catch(() => ({}))) as { action?: string };
		if (body.action !== "summarize") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
		const { results } = await env.DB
			.prepare(
				`SELECT id, form_id, respondent_email, answers_json, submitted_at
				 FROM ep_form_responses WHERE form_id = ? ORDER BY submitted_at DESC LIMIT ?`,
			)
			.bind(id, MAX_SUMMARY_RESPONSES)
			.all<{
				id: string;
				form_id: string;
				respondent_email: string | null;
				answers_json: string;
				submitted_at: number;
			}>();
		const responses: FormResponseItem[] = (results ?? []).map((r) => ({
			id: r.id,
			formId: r.form_id,
			respondentEmail: r.respondent_email,
			answers: JSON.parse(r.answers_json || "{}") as Record<string, string | string[]>,
			submittedAt: Number(r.submitted_at),
		}));
		const result = await summarizeFormResponses(env, {
			userId: user.id,
			locale,
			fields: JSON.parse(form.fields_json || "[]") as FormField[],
			responses,
		});
		return NextResponse.json(result);
	} catch (error) {
		if (error instanceof FormsAiError) {
			return NextResponse.json(
				{
					error:
						error.code === "no_text_layer"
							? "This PDF has no usable text (it looks scanned) and no OCR profile is available. Enable the optional PaddleOCR/RapidOCR profile (OCR_PROFILE) or upload a PDF with a text layer."
							: `Forms AI unavailable: ${error.code}`,
					code: error.code,
				},
				{ status: ERROR_STATUS[error.code] ?? 500 },
			);
		}
		throw error;
	}
}
