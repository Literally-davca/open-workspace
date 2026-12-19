import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { newId } from "@/lib/ids";
import { ensureFontTables, type DocumentTypographyStyles } from "@/lib/workspace/fonts";
import { readJsonBody } from "@/lib/http/request";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const textStyleSpecSchema = z.object({
	fontFamily: z.string().max(160).optional(),
	fontSizePx: z.number().min(9).max(96),
	fontWeight: z.number().min(100).max(900),
	italic: z.boolean().optional(),
	underline: z.boolean().optional(),
	uppercase: z.boolean().optional(),
	color: z.string().regex(/^#[0-9a-fA-F]{3,6}$/).optional(),
	lineHeight: z.number().min(1).max(3),
	marginTopPx: z.number().min(0).max(120),
	marginBottomPx: z.number().min(0).max(120),
});

const stylesSchema = z.object({
	normal: textStyleSpecSchema,
	h1: textStyleSpecSchema,
	h2: textStyleSpecSchema,
	h3: textStyleSpecSchema,
	h4: textStyleSpecSchema,
	h5: textStyleSpecSchema,
	h6: textStyleSpecSchema,
	blockquote: textStyleSpecSchema.optional(),
});

const savePresetSchema = z.object({
	id: z.string().max(64).optional(),
	name: z.string().trim().min(1).max(80),
	isDefault: z.boolean().optional(),
	styles: stylesSchema,
});

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "docs"))) {
		return NextResponse.json({ error: "Docs module is disabled" }, { status: 403 });
	}
	await ensureFontTables(env.DB);
	const res = await env.DB.prepare(
		`SELECT id, name, is_default, styles_json, updated_at
		 FROM ep_user_heading_presets
		 WHERE owner_id = ?
		 ORDER BY is_default DESC, updated_at DESC`,
	)
		.bind(user.id)
		.all<Record<string, unknown>>();

	const presets = (res.results ?? []).map((row) => ({
		id: String(row.id),
		name: String(row.name),
		isDefault: Number(row.is_default) === 1,
		styles: JSON.parse(String(row.styles_json)) as DocumentTypographyStyles,
		updatedAt: Number(row.updated_at),
	}));
	return NextResponse.json({ presets }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "docs"))) {
		return NextResponse.json({ error: "Docs module is disabled" }, { status: 403 });
	}
	await ensureFontTables(env.DB);

	const raw = await readJsonBody(request, 32 * 1024).catch(() => null);
	const parsed = savePresetSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid heading preset" }, { status: 400 });
	}

	const { name, isDefault, styles } = parsed.data;
	const id = parsed.data.id || newId("hpre");
	const now = Date.now();

	// Owner-checked upsert, spelled out: the previous conflict-upsert form
	// let any signed-in user overwrite another user's preset by supplying
	// its id, and that raw syntax does not run on MySQL at all.
	const existing = parsed.data.id
		? await env.DB.prepare(`SELECT owner_id FROM ep_user_heading_presets WHERE id = ? LIMIT 1`)
				.bind(id)
				.first<{ owner_id: string }>()
		: null;
	if (existing && existing.owner_id !== user.id) {
		return NextResponse.json({ error: "Preset not found" }, { status: 404 });
	}

	if (isDefault) {
		await env.DB.prepare(`UPDATE ep_user_heading_presets SET is_default = 0 WHERE owner_id = ?`)
			.bind(user.id)
			.run();
	}

	if (existing) {
		const result = await env.DB.prepare(
			`UPDATE ep_user_heading_presets
			 SET name = ?, is_default = ?, styles_json = ?, updated_at = ?
			 WHERE id = ? AND owner_id = ?`,
		)
			.bind(name, isDefault ? 1 : 0, JSON.stringify(styles), now, id, user.id)
			.run();
		if (!result.meta?.changes) {
			return NextResponse.json({ error: "Preset not found" }, { status: 404 });
		}
	} else {
		await env.DB.prepare(
			`INSERT INTO ep_user_heading_presets (id, owner_id, name, is_default, styles_json, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
			.bind(id, user.id, name, isDefault ? 1 : 0, JSON.stringify(styles), now)
			.run();
	}

	return NextResponse.json(
		{ preset: { id, name, isDefault: Boolean(isDefault), styles, updatedAt: now } },
		{ status: 201 },
	);
}

export async function DELETE(request: Request) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "docs"))) {
		return NextResponse.json({ error: "Docs module is disabled" }, { status: 403 });
	}
	await ensureFontTables(env.DB);
	const id = new URL(request.url).searchParams.get("id")?.trim();
	if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

	const result = await env.DB.prepare(`DELETE FROM ep_user_heading_presets WHERE id = ? AND owner_id = ?`)
		.bind(id, user.id)
		.run();
	if (!result.meta?.changes) {
		return NextResponse.json({ error: "Preset not found" }, { status: 404 });
	}
	return NextResponse.json({ ok: true });
}
