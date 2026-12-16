import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { THEME_IDS, THEME_MODULE_IDS, type ThemePreferences } from "@/components/theme-utils";

/**
 * The signed-in user's theme preference: one global theme plus optional
 * per-app overrides. The browser mirrors it to localStorage for pre-paint
 * application; this copy makes the choice follow the account across devices.
 * `updatedAt` is the client's change timestamp and decides which copy wins.
 */

async function ensureThemePrefsTable(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_user_theme_preferences (
				user_id TEXT PRIMARY KEY,
				global_theme TEXT NOT NULL DEFAULT 'system',
				module_themes TEXT NOT NULL DEFAULT '{}',
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
}

const themePreferenceSchema = z.enum(["system", ...THEME_IDS] as [string, ...string[]]);
const preferencesSchema = z.object({
	global: themePreferenceSchema,
	modules: z.record(z.string(), themePreferenceSchema).default({}),
	updatedAt: z.number().int().min(0).default(0),
});

function sanitizeModules(modules: Record<string, string>): ThemePreferences["modules"] {
	const clean: ThemePreferences["modules"] = {};
	for (const moduleId of THEME_MODULE_IDS) {
		const preference = modules[moduleId];
		if (preference) clean[moduleId] = preference as ThemePreferences["global"];
	}
	return clean;
}

async function readPreferences(db: D1Database, userId: string): Promise<ThemePreferences> {
	const row = await db
		.prepare(`SELECT global_theme, module_themes, updated_at FROM ep_user_theme_preferences WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ global_theme: string; module_themes: string; updated_at: number }>();
	if (!row) return { global: "system", modules: {}, updatedAt: 0 };
	let modules: Record<string, string> = {};
	try {
		modules = JSON.parse(row.module_themes) as Record<string, string>;
	} catch {
		modules = {};
	}
	const parsed = preferencesSchema.safeParse({ global: row.global_theme, modules, updatedAt: Number(row.updated_at) });
	if (!parsed.success) return { global: "system", modules: {}, updatedAt: 0 };
	return {
		global: parsed.data.global as ThemePreferences["global"],
		modules: sanitizeModules(parsed.data.modules),
		updatedAt: parsed.data.updatedAt,
	};
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureThemePrefsTable(env.DB);
	const preferences = await readPreferences(env.DB, user.id);
	return NextResponse.json({ preferences }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureThemePrefsTable(env.DB);

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = preferencesSchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid theme preferences" }, { status: 400 });

	const preferences: ThemePreferences = {
		global: parsed.data.global as ThemePreferences["global"],
		modules: sanitizeModules(parsed.data.modules),
		updatedAt: parsed.data.updatedAt,
	};

	// A stale tab must not overwrite a newer choice from another device.
	const existing = await readPreferences(env.DB, user.id);
	if (existing.updatedAt > preferences.updatedAt) {
		return NextResponse.json({ preferences: existing });
	}

	await env.DB
		.prepare(
			`INSERT INTO ep_user_theme_preferences (user_id, global_theme, module_themes, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(user_id) DO UPDATE SET global_theme = excluded.global_theme,
				module_themes = excluded.module_themes, updated_at = excluded.updated_at`,
		)
		.bind(user.id, preferences.global, JSON.stringify(preferences.modules), preferences.updatedAt)
		.run();
	return NextResponse.json({ preferences });
}
