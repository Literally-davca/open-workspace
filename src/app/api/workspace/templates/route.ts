import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { ensureOnce } from "@/lib/ensure-once";
import { getRequestLocale } from "@/lib/i18n/server";
import {
	anyTemplatePreviewLines,
	builtinTemplates,
	isTemplateKind,
	isValidAnyTemplateContent,
	type TemplateKind,
} from "@/lib/workspace/templates";
import { isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";
import { checkModuleAccess } from "@/lib/workspace/module-access";

/**
 * The table is created by migration 0132 (0056 on pg/mysql); this keeps
 * installs that have not run it yet working, with the same shape.
 */
async function ensureTemplatesTable(db: D1Database) {
	await ensureOnce(db, "ep_workspace_templates", () => createTemplatesTable(db));
}

async function createTemplatesTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_workspace_templates (
				id VARCHAR(191) PRIMARY KEY,
				kind VARCHAR(16) NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				content TEXT NOT NULL DEFAULT '',
				owner_id VARCHAR(191) NOT NULL,
				is_shared INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createTemplateSchema = z.object({
	kind: z.enum(["doc", "sheet", "slide", "form", "task"]),
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(300).optional(),
	content: z.string().max(5 * 1024 * 1024).default(""),
	isShared: z.boolean().optional(),
});

type TemplateRow = {
	id: string;
	kind: TemplateKind;
	name: string;
	description: string;
	content: string;
	owner_id: string;
	is_shared: number;
	updated_at: number;
};

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTemplatesTable(env.DB);
	const params = new URL(request.url).searchParams;
	const kindParam = params.get("kind");
	const kind = isTemplateKind(kindParam) ? kindParam : null;
	const query = (params.get("q") ?? "").trim().toLowerCase().slice(0, 80);

	const { results } = kind
		? await env.DB
				.prepare(
					`SELECT id, kind, name, description, substr(content, 1, 32768) AS content, owner_id, is_shared, updated_at
					 FROM ep_workspace_templates
					 WHERE kind = ? AND (owner_id = ? OR is_shared = 1)
					 ORDER BY updated_at DESC LIMIT 500`,
				)
				.bind(kind, user.id)
				.all<TemplateRow>()
		: await env.DB
				.prepare(
					`SELECT id, kind, name, description, substr(content, 1, 32768) AS content, owner_id, is_shared, updated_at
					 FROM ep_workspace_templates
					 WHERE owner_id = ? OR is_shared = 1
					 ORDER BY updated_at DESC LIMIT 500`,
				)
				.bind(user.id)
				.all<TemplateRow>();

	const locale = await getRequestLocale();
	const builtins = builtinTemplates(kind, locale).map((t) => ({
		id: t.id,
		kind: t.kind,
		name: t.name,
		description: t.description,
		category: t.category,
		builtin: true,
		isShared: false,
		isMine: false,
		canDelete: false,
		preview: anyTemplatePreviewLines(t.kind, t.content),
	}));

	const custom = (results ?? []).filter((row) => isTemplateKind(row.kind)).map((row) => ({
		id: row.id,
		kind: row.kind,
		name: row.name,
		description: row.description,
		category: "custom" as const,
		builtin: false,
		isShared: Boolean(row.is_shared),
		isMine: row.owner_id === user.id,
		canDelete: row.owner_id === user.id,
		updatedAt: new Date(Number(row.updated_at)).toISOString(),
		preview: anyTemplatePreviewLines(row.kind, row.content),
	}));

	// A disabled module's templates (built-in and custom) stay out of the
	// gallery: picking one would only lead into the disabled editor.
	const kinds = [...new Set([...builtins, ...custom].map((t) => t.kind))];
	const enabledKinds = new Set<TemplateKind>();
	await Promise.all(
		kinds.map(async (k) => {
			if (await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[k])) enabledKinds.add(k);
		}),
	);
	const templates = [...builtins, ...custom].filter(
		(t) => enabledKinds.has(t.kind) && (!query || `${t.name} ${t.description}`.toLowerCase().includes(query)),
	);
	return NextResponse.json({ templates }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	await ensureTemplatesTable(env.DB);

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 6 * 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createTemplateSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid template payload" }, { status: 400 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, WORKSPACE_KIND_MODULE[parsed.data.kind]))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	if (!(await checkModuleAccess(env.DB, user, WORKSPACE_KIND_MODULE[parsed.data.kind], "write")).allowed) {
		return NextResponse.json({ error: "Module access denied" }, { status: 403 });
	}
	if (!isValidAnyTemplateContent(parsed.data.kind, parsed.data.content)) {
		return NextResponse.json({ error: "Template content does not match its kind" }, { status: 400 });
	}
	// Bound per-user template storage: content can be megabytes each and
	// shared templates are parsed into every gallery listing.
	const owned = await env.DB
		.prepare("SELECT COUNT(*) AS total FROM ep_workspace_templates WHERE owner_id = ?")
		.bind(user.id)
		.first<{ total?: number }>();
	if (Number(owned?.total ?? 0) >= 200) {
		return NextResponse.json({ error: "Template limit reached; delete an old template first" }, { status: 409 });
	}

	const id = newId("tpl");
	const now = Date.now();
	await env.DB
		.prepare(
			`INSERT INTO ep_workspace_templates (id, kind, name, description, content, owner_id, is_shared, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			id,
			parsed.data.kind,
			parsed.data.name,
			parsed.data.description ?? "",
			parsed.data.content,
			user.id,
			parsed.data.isShared ? 1 : 0,
			now,
			now,
		)
		.run();

	return NextResponse.json(
		{
			template: {
				id,
				kind: parsed.data.kind,
				name: parsed.data.name,
				description: parsed.data.description ?? "",
				category: "custom",
				builtin: false,
				isShared: Boolean(parsed.data.isShared),
				isMine: true,
				canDelete: true,
				preview: anyTemplatePreviewLines(parsed.data.kind, parsed.data.content),
			},
		},
		{ status: 201 },
	);
}
