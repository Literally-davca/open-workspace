import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { ensureFormsTables, isValidThemeColor, parseFormSettings, publicFormField, type FormField, type FormResponseItem, type ResponseGrade } from "@/lib/workspace/forms";
import { formFieldsSchema, formSettingsSchema } from "../field-schema";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

const updateFormSchema = z.object({
	// Restore from trash; handled before the normal update below.
	restore: z.boolean().optional(),
	title: z.string().trim().min(1).max(200).optional(),
	description: z.string().max(2000).optional(),
	fields: formFieldsSchema.min(1).optional(),
	acceptingResponses: z.boolean().optional(),
	themeColor: z.string().refine(isValidThemeColor, "Invalid theme color").optional(),
	settings: formSettingsSchema.optional(),
});

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	const { id } = await params;
	await ensureFormsTables(env.DB);

	const row = await env.DB
		.prepare(
			`SELECT id, owner_id, title, description, fields_json, accepting_responses, theme_color, settings_json, created_at, updated_at
			 FROM ep_forms WHERE id = ? AND trashed_at IS NULL`,
		)
		.bind(id)
		.first<{
			id: string;
			owner_id: string;
			title: string;
			description: string;
			fields_json: string;
			accepting_responses: number;
			theme_color: string;
			settings_json: string | null;
			created_at: number;
			updated_at: number;
		}>();

	if (!row) {
		return NextResponse.json({ error: "Form not found" }, { status: 404 });
	}

	const url = new URL(request.url);
	const isPublic = url.searchParams.get("public") === "1";

	const form = {
		id: row.id,
		ownerId: row.owner_id,
		title: row.title,
		description: row.description,
		fields: JSON.parse(row.fields_json || "[]") as FormField[],
		acceptingResponses: Boolean(row.accepting_responses),
		themeColor: row.theme_color || "#7c3aed",
		settings: parseFormSettings(row.settings_json),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};

	if (isPublic) {
		return NextResponse.json(
			{
				form: {
					id: form.id,
					title: form.title,
					description: form.description,
					// Answer keys/feedback and upload destinations never go public.
					fields: form.fields.map(publicFormField),
					acceptingResponses: form.acceptingResponses,
					themeColor: form.themeColor,
					settings: { quizEnabled: form.settings.quizEnabled, releaseResults: form.settings.releaseResults },
				},
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (row.owner_id !== user.id) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	// Paginated so a form with many responses cannot return an unbounded
	// payload; the builder client walks the pages for analytics and CSV.
	const limitParam = Number(url.searchParams.get("limit"));
	const offsetParam = Number(url.searchParams.get("offset"));
	const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 1000) : 500;
	const offset = Number.isFinite(offsetParam) && offsetParam > 0 ? Math.floor(offsetParam) : 0;
	const totalRow = await env.DB
		.prepare(`SELECT COUNT(*) AS total FROM ep_form_responses WHERE form_id = ?`)
		.bind(id)
		.first<{ total: number }>();
	const responsesTotal = Number(totalRow?.total ?? 0);

	const { results } = await env.DB
		.prepare(
			`SELECT id, form_id, respondent_email, answers_json, grade_json, submitted_at
			 FROM ep_form_responses WHERE form_id = ? ORDER BY submitted_at DESC, id DESC LIMIT ? OFFSET ?`,
		)
		.bind(id, limit, offset)
		.all<{
			id: string;
			form_id: string;
			respondent_email: string | null;
			answers_json: string;
			grade_json: string | null;
			submitted_at: number;
		}>();

	const responses: FormResponseItem[] = (results ?? []).map((r) => ({
		id: r.id,
		formId: r.form_id,
		respondentEmail: r.respondent_email,
		answers: JSON.parse(r.answers_json || "{}") as Record<string, string | string[]>,
		grade: r.grade_json ? (JSON.parse(r.grade_json) as ResponseGrade) : null,
		submittedAt: Number(r.submitted_at),
	}));

	return NextResponse.json(
		{ form, responses, responsesTotal, responsesLimit: limit, responsesOffset: offset, hasMoreResponses: offset + responses.length < responsesTotal },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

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
	const { id } = await params;
	await ensureFormsTables(env.DB);

	const existing = await env.DB
		.prepare(`SELECT id, owner_id, title, description, fields_json, accepting_responses, theme_color, settings_json, trashed_at FROM ep_forms WHERE id = ?`)
		.bind(id)
		.first<{
			id: string;
			owner_id: string;
			title: string;
			description: string;
			fields_json: string;
			accepting_responses: number;
			theme_color: string;
			settings_json: string | null;
			trashed_at: number | null;
		}>();
	if (!existing) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (existing.owner_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 256 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateFormSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid form update" }, { status: 400 });

	const now = Date.now();
	if (parsed.data.restore) {
		await env.DB.prepare(`UPDATE ep_forms SET trashed_at = NULL, updated_at = ? WHERE id = ?`).bind(now, id).run();
		return NextResponse.json({ ok: true, restored: true, updatedAt: now });
	}
	// A trashed form is not editable until restored.
	if (existing.trashed_at) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	await env.DB
		.prepare(
			`UPDATE ep_forms
			 SET title = ?, description = ?, fields_json = ?, accepting_responses = ?, theme_color = ?, settings_json = ?, updated_at = ?
			 WHERE id = ?`,
		)
		.bind(
			parsed.data.title ?? existing.title,
			parsed.data.description ?? existing.description,
			parsed.data.fields ? JSON.stringify(parsed.data.fields) : existing.fields_json,
			parsed.data.acceptingResponses === undefined ? existing.accepting_responses : parsed.data.acceptingResponses ? 1 : 0,
			parsed.data.themeColor ?? existing.theme_color,
			parsed.data.settings ? JSON.stringify(parsed.data.settings) : existing.settings_json,
			now,
			id,
		)
		.run();

	return NextResponse.json({ ok: true, updatedAt: now });
}

export async function DELETE(request: Request, { params }: Params) {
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

	const existing = await env.DB.prepare(`SELECT owner_id, trashed_at FROM ep_forms WHERE id = ?`).bind(id).first<{ owner_id: string; trashed_at: number | null }>();
	if (!existing) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (existing.owner_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

	// Default DELETE moves the form to the trash (responses/uploads kept,
	// restorable, public link stops working). Permanent deletion is explicit
	// (?permanent=1, from the trash view) so a repeated DELETE can never
	// silently escalate into wiping the responses.
	const permanent = new URL(request.url).searchParams.get("permanent") === "1";
	if (!permanent) {
		const trashedAt = existing.trashed_at ? Number(existing.trashed_at) : Date.now();
		if (!existing.trashed_at) {
			await env.DB.prepare(`UPDATE ep_forms SET trashed_at = ? WHERE id = ?`).bind(trashedAt, id).run();
		}
		return NextResponse.json({ ok: true, trashed: true, trashedAt });
	}
	await env.DB.prepare(`DELETE FROM ep_form_uploads WHERE form_id = ?`).bind(id).run().catch(() => undefined);
	await env.DB.prepare(`DELETE FROM ep_form_responses WHERE form_id = ?`).bind(id).run();
	await env.DB.prepare(`DELETE FROM ep_forms WHERE id = ?`).bind(id).run();
	return NextResponse.json({ ok: true, deleted: true });
}
