import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { upsertRow } from "@/lib/upsert";

function isSafeSidePanelUrl(raw: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 1000) return false;
	// "/\evil.example" is treated by browsers as protocol-relative
	// ("//evil.example"), so reject backslashes in relative URLs too.
	if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.includes("\\")) return true;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

const sidePanelItemSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("app"),
		id: z.string().min(1).max(64),
		appId: z.string().min(1).max(64),
		mode: z.enum(["drawer", "shortcut"]).default("drawer"),
		hidden: z.boolean().optional(),
	}),
	z.object({
		kind: z.literal("custom-link"),
		id: z.string().min(1).max(64),
		label: z.string().trim().min(1).max(60),
		url: z.string().trim().refine(isSafeSidePanelUrl, "Invalid URL"),
		iconType: z.enum(["favicon", "emoji", "lucide"]).default("favicon"),
		iconValue: z.string().max(40).default("🔗"),
		openMode: z.enum(["new-tab", "iframe"]).default("new-tab"),
		hidden: z.boolean().optional(),
	}),
	z.object({
		kind: z.literal("separator"),
		id: z.string().min(1).max(64),
	}),
]);

const sidePanelConfigSchema = z.object({
	hidden: z.boolean().default(false),
	drawerWidthPx: z.number().int().min(280).max(560).default(320),
	items: z.array(sidePanelItemSchema).max(60),
	/** "dashboardId:widgetId" KPI widgets pinned to the rail Dashboards view. */
	pinnedKpiWidgetIds: z
		.array(z.string().min(3).max(400).regex(/^[^:]+:[^:]+$/))
		.max(12)
		.default([]),
	updatedAt: z.number().int().min(0).default(0),
});

export type SidePanelItem = z.infer<typeof sidePanelItemSchema>;
export type SidePanelConfig = z.infer<typeof sidePanelConfigSchema>;

let ensuredTable = false;

async function ensureTable(db: D1Database) {
	if (ensuredTable) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_user_side_panel_preferences (
				user_id TEXT PRIMARY KEY,
				config_json TEXT NOT NULL,
				updated_at BIGINT NOT NULL DEFAULT 0
			)`,
		)
		.run();
	ensuredTable = true;
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTable(env.DB);

	const row = await env.DB.prepare(
		`SELECT config_json, updated_at FROM ep_user_side_panel_preferences WHERE user_id = ?`,
	)
		.bind(user.id)
		.first<{ config_json?: string; updated_at?: number }>();

	if (!row?.config_json) {
		return NextResponse.json({ config: null }, { headers: { "Cache-Control": "no-store" } });
	}
	try {
		const parsed = sidePanelConfigSchema.safeParse(JSON.parse(row.config_json));
		return NextResponse.json(
			{ config: parsed.success ? { ...parsed.data, updatedAt: Number(row.updated_at ?? parsed.data.updatedAt) } : null },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch {
		return NextResponse.json({ config: null }, { headers: { "Cache-Control": "no-store" } });
	}
}

export async function PUT(request: Request) {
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
	await ensureTable(env.DB);

	const text = await request.text();
	if (text.length > 32 * 1024) {
		return NextResponse.json({ error: "Payload too large" }, { status: 413 });
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
	}
	const parsed = sidePanelConfigSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid side panel configuration" }, { status: 400 });
	}

	const incoming = { ...parsed.data, updatedAt: parsed.data.updatedAt || Date.now() };
	const existing = await env.DB.prepare(
		`SELECT config_json, updated_at FROM ep_user_side_panel_preferences WHERE user_id = ?`,
	)
		.bind(user.id)
		.first<{ config_json?: string; updated_at?: number }>();

	if (existing && Number(existing.updated_at ?? 0) > incoming.updatedAt) {
		return NextResponse.json({ config: JSON.parse(String(existing.config_json)) });
	}

	await upsertRow(
		env.DB,
		"ep_user_side_panel_preferences",
		["user_id", "config_json", "updated_at"],
		[user.id, JSON.stringify(incoming), incoming.updatedAt],
		["user_id"],
	);

	return NextResponse.json({ config: incoming });
}
