import { isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { recordAudit } from "@/lib/audit/audit-log";

const updateQuotaSchema = z.object({
	target: z.enum(["user", "shared_drive"]),
	id: z.string().min(1).max(128),
	quotaBytes: z.number().int().min(0).max(100 * 1024 * 1024 * 1024 * 1024).nullable(),
});

async function ensureUserQuotasTable(db: CloudflareEnv["DB"]) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_user_quotas (
				user_id TEXT PRIMARY KEY,
				quota_bytes BIGINT,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

export async function GET(request: Request) {
	const env = getEnv();
	try {
		assertPrimaryAdmin(await requireUser(env, request));
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const db = getDb(env);
	const allUsers = await db
		.select({ id: users.id, email: users.email, name: users.name, role: users.role })
		.from(users)
		.where(isNull(users.deletedAt));

	const items = await db
		.select({ ownerId: driveItems.ownerId, parentId: driveItems.parentId, size: driveItems.size })
		.from(driveItems)
		.where(isNull(driveItems.trashedAt));

	const bytesByUser = new Map<string, number>();
	const bytesByParent = new Map<string, number>();
	for (const item of items) {
		bytesByUser.set(item.ownerId, (bytesByUser.get(item.ownerId) ?? 0) + item.size);
		if (item.parentId) {
			bytesByParent.set(item.parentId, (bytesByParent.get(item.parentId) ?? 0) + item.size);
		}
	}

	const userQuotas = new Map<string, number | null>();
	try {
		await ensureUserQuotasTable(env.DB);
		const { results } = await env.DB
			.prepare(`SELECT user_id, quota_bytes FROM ep_user_quotas`)
			.all<{ user_id: string; quota_bytes: number | null }>();
		for (const row of results ?? []) {
			userQuotas.set(row.user_id, row.quota_bytes === null ? null : Number(row.quota_bytes));
		}
	} catch {
		// ignore
	}

	let sharedDrives: { id: string; name: string; usedBytes: number; quotaBytes: number | null }[] = [];
	try {
		const { results } = await env.DB
			.prepare(`SELECT id, name, quota_bytes FROM ep_shared_drives ORDER BY name ASC`)
			.all<{ id: string; name: string; quota_bytes: number | null }>();
		sharedDrives = (results ?? []).map((d) => ({
			id: d.id,
			name: d.name,
			usedBytes: bytesByParent.get(d.id) ?? 0,
			quotaBytes: d.quota_bytes === null ? null : Number(d.quota_bytes),
		}));
	} catch {
		sharedDrives = [];
	}

	return NextResponse.json(
		{
			users: allUsers.map((u) => ({
				id: u.id,
				email: u.email,
				name: u.name,
				role: u.role,
				usedBytes: bytesByUser.get(u.id) ?? 0,
				quotaBytes: userQuotas.get(u.id) ?? null,
			})),
			sharedDrives,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	let actorId: string;
	try {
		const actor = await requireUser(env, request);
		assertPrimaryAdmin(actor);
		actorId = actor.id;
	} catch {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = updateQuotaSchema.safeParse(raw);
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid quota payload" }, { status: 400 });
	}

	const { target, id, quotaBytes } = parsed.data;
	try {
		if (target === "shared_drive") {
			await env.DB
				.prepare(`UPDATE ep_shared_drives SET quota_bytes = ? WHERE id = ?`)
				.bind(quotaBytes, id)
				.run();
		} else {
			await ensureUserQuotasTable(env.DB);
			await env.DB
				.prepare(
					`INSERT INTO ep_user_quotas (user_id, quota_bytes, updated_at)
					 VALUES (?, ?, ?)
					 ON CONFLICT(user_id) DO UPDATE SET quota_bytes = excluded.quota_bytes, updated_at = excluded.updated_at`,
				)
				.bind(id, quotaBytes, Date.now())
				.run();
		}
	} catch (err) {
		return NextResponse.json(
			{ error: err instanceof Error ? err.message : "Failed to update quota" },
			{ status: 500 },
		);
	}

	await recordAudit(env, {
		actorUserId: actorId,
		targetUserId: target === "user" ? id : null,
		action: "admin.quota_changed",
		metadata: { target, quotaBytes },
		request,
	});
	return NextResponse.json({ ok: true, target, id, quotaBytes });
}
