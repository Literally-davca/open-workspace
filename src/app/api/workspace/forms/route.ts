import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { getRequestLocale } from "@/lib/i18n/server";
import { ensureFormsTables, FORM_TEMPLATES, isValidThemeColor, localizeFormTemplate, parseFormSettings, parseFormTemplateContent, type FormField } from "@/lib/workspace/forms";
import { orgAllowsModule } from "@/lib/admin/org";
import { formFieldsSchema, formSettingsSchema } from "./field-schema";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const createFormSchema = z.object({
	title: z.string().trim().min(1).max(200).optional(),
	description: z.string().max(2000).optional(),
	templateId: z.string().optional(),
	fields: formFieldsSchema.optional(),
	themeColor: z.string().refine(isValidThemeColor, "Invalid theme color").optional(),
	settings: formSettingsSchema.optional(),
});

export async function GET(request: Request) {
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

	if (!(await orgAllowsModule(env.DB, user.id, "forms"))) {
		return NextResponse.json({ error: "Forms is disabled for your organization unit" }, { status: 403 });
	}
	await ensureFormsTables(env.DB);
	// Trash is a separate listing (?trashed=1); the hub's main list never
	// mixes soft-deleted forms back in.
	const trashedOnly = new URL(request.url).searchParams.get("trashed") === "1";
	const { results } = await env.DB
		.prepare(
			`SELECT f.id, f.owner_id, f.title, f.description, f.fields_json, f.accepting_responses, f.theme_color, f.settings_json, f.trashed_at, f.created_at, f.updated_at,
			        (SELECT COUNT(*) FROM ep_form_responses r WHERE r.form_id = f.id) AS response_count
			 FROM ep_forms f
			 WHERE f.owner_id = ? AND f.trashed_at IS ${trashedOnly ? "NOT NULL" : "NULL"}
			 ORDER BY ${trashedOnly ? "f.trashed_at" : "f.updated_at"} DESC LIMIT 500`,
		)
		.bind(user.id)
		.all<{
			id: string;
			owner_id: string;
			title: string;
			description: string;
			fields_json: string;
			accepting_responses: number;
			theme_color: string;
			settings_json: string | null;
			trashed_at: number | null;
			created_at: number;
			updated_at: number;
			response_count: number;
		}>();

	const forms = (results ?? []).map((row) => ({
		id: row.id,
		ownerId: row.owner_id,
		title: row.title,
		description: row.description,
		// The hub only shows a question count; shipping every form's full
		// field definitions made the listing payload grow with form size.
		fields: [] as FormField[],
		fieldCount: (JSON.parse(row.fields_json || "[]") as FormField[]).length,
		acceptingResponses: Boolean(row.accepting_responses),
		themeColor: row.theme_color || "#7c3aed",
		settings: parseFormSettings(row.settings_json),
		responseCount: Number(row.response_count ?? 0),
		trashedAt: row.trashed_at ? Number(row.trashed_at) : null,
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	}));

	return NextResponse.json({ forms }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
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
	if (!(await orgAllowsModule(env.DB, user.id, "forms"))) {
		return NextResponse.json({ error: "Forms is disabled for your organization unit" }, { status: 403 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 256 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createFormSchema.safeParse(raw ?? {});
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid form payload" }, { status: 400 });
	}

	const locale = await getRequestLocale();
	// A templateId is either a built-in form template or one of the caller's
	// own / workspace-shared custom templates (kind "form" in the shared
	// templates table); anything else is refused instead of silently blank.
	let templateName = "";
	let templateDescription = "";
	let templateFields: FormField[] | null = null;
	let templateThemeColor: string | undefined;
	if (parsed.data.templateId) {
		const builtin = FORM_TEMPLATES.find((t) => t.id === parsed.data.templateId);
		if (builtin) {
			const tpl = localizeFormTemplate(builtin, locale);
			templateName = tpl.id === "blank" ? "" : tpl.name;
			templateDescription = tpl.id === "blank" ? "" : tpl.description;
			templateFields = tpl.fields;
		} else {
			let row: { name: string; description: string; content: string } | null = null;
			try {
				row = await env.DB
					.prepare(
						`SELECT name, description, content FROM ep_workspace_templates
						 WHERE id = ? AND kind = 'form' AND (owner_id = ? OR is_shared = 1) LIMIT 1`,
					)
					.bind(parsed.data.templateId, user.id)
					.first<{ name: string; description: string; content: string }>();
			} catch {
				row = null;
			}
			const content = row ? parseFormTemplateContent(row.content) : null;
			if (!row || !content) {
				return NextResponse.json({ error: "Template not found" }, { status: 404 });
			}
			templateName = row.name;
			templateDescription = content.description || row.description;
			templateFields = content.fields;
			templateThemeColor = content.themeColor;
		}
	}
	const blank = FORM_TEMPLATES[0]!;
	const title = parsed.data.title || templateName || (locale === "cs" ? "Formulář bez názvu" : "Untitled form");
	const description = parsed.data.description ?? templateDescription;
	const fields =
		parsed.data.fields && parsed.data.fields.length > 0
			? parsed.data.fields
			: (templateFields ?? localizeFormTemplate(blank, locale).fields);
	const themeColor = parsed.data.themeColor || templateThemeColor || "#7c3aed";
	const id = newId("frm");
	const now = Date.now();

	await ensureFormsTables(env.DB);
	await env.DB
		.prepare(
			`INSERT INTO ep_forms (id, owner_id, title, description, fields_json, accepting_responses, theme_color, settings_json, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
		)
		.bind(id, user.id, title, description, JSON.stringify(fields), themeColor, JSON.stringify(parsed.data.settings ?? parseFormSettings(null)), now, now)
		.run();

	return NextResponse.json(
		{
			form: {
				id,
				ownerId: user.id,
				title,
				description,
				fields,
				acceptingResponses: true,
				themeColor,
				settings: parsed.data.settings ?? parseFormSettings(null),
				responseCount: 0,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ status: 201 },
	);
}
