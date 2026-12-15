import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { getRequestLocale } from "@/lib/i18n/server";
import { BUILTIN_TEMPLATES, localizeBuiltinTemplate, type WorkspaceFileKind } from "@/lib/workspace/files";

async function ensureTemplatesTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_workspace_templates (
				id TEXT PRIMARY KEY,
				kind TEXT NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				content TEXT NOT NULL DEFAULT '',
				owner_id TEXT NOT NULL,
				is_shared INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

const createTemplateSchema = z.object({
	kind: z.enum(["doc", "sheet", "slide"]),
	name: z.string().trim().min(1).max(120),
	description: z.string().trim().max(300).optional(),
	content: z.string().max(5 * 1024 * 1024).default(""),
	isShared: z.boolean().optional(),
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTemplatesTable(env.DB);
	const kind = new URL(request.url).searchParams.get("kind") as WorkspaceFileKind | null;

	const { results } = kind
		? await env.DB
				.prepare(
					`SELECT id, kind, name, description, owner_id, is_shared, updated_at
					 FROM ep_workspace_templates
					 WHERE kind = ? AND (owner_id = ? OR is_shared = 1)
					 ORDER BY updated_at DESC`,
				)
				.bind(kind, user.id)
				.all<{ id: string; kind: WorkspaceFileKind; name: string; description: string; owner_id: string; is_shared: number; updated_at: number }>()
		: await env.DB
				.prepare(
					`SELECT id, kind, name, description, owner_id, is_shared, updated_at
					 FROM ep_workspace_templates
					 WHERE owner_id = ? OR is_shared = 1
					 ORDER BY updated_at DESC`,
				)
				.bind(user.id)
				.all<{ id: string; kind: WorkspaceFileKind; name: string; description: string; owner_id: string; is_shared: number; updated_at: number }>();

	const locale = await getRequestLocale();
	const builtins = BUILTIN_TEMPLATES.filter((t) => !kind || t.kind === kind).map((raw) => localizeBuiltinTemplate(raw, locale)).map((t) => ({
		id: t.id,
		kind: t.kind,
		name: t.name,
		description: t.description,
		builtin: true,
		canDelete: false,
	}));

	const custom = (results ?? []).map((row) => ({
		id: row.id,
		kind: row.kind,
		name: row.name,
		description: row.description,
		builtin: false,
		isShared: Boolean(row.is_shared),
		canDelete: row.owner_id === user.id,
	}));

	return NextResponse.json({ templates: [...builtins, ...custom] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
				builtin: false,
				isShared: Boolean(parsed.data.isShared),
				canDelete: true,
			},
		},
		{ status: 201 },
	);
}
