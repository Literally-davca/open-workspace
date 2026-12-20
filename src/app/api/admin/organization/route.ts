import { NextResponse } from "next/server";
import { z } from "zod";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { recordAudit } from "@/lib/audit/audit-log";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import {
	effectiveSettingsForUser,
	ensureOrgTables,
	parseOrgSettings,
	type OrgSettings,
} from "@/lib/admin/org";
import { sweepExpiredTempAdmins } from "@/lib/admin/temp-admin";

/**
 * Organization administration: OUs (tree), org groups, one OU per user,
 * many groups per user, inherited settings. Primary admin only; every
 * mutation is audited. Settings are stored as JSON per OU/group and merged
 * by resolveOrgSettings (see src/lib/admin/org.ts).
 */

async function requirePrimary(request: Request) {
	const env = getEnv();
	try {
		const user = await requireUser(env, request);
		if (!isPrimaryAdmin(user)) {
			return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
		}
		return { env, user };
	} catch {
		return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	}
}

export async function GET(request: Request) {
	const auth = await requirePrimary(request);
	if (auth.error) return auth.error;
	const { env } = auth;
	await sweepExpiredTempAdmins(env);
	await ensureOrgTables(env.DB);
	const units = await env.DB
		.prepare(`SELECT id, name, parent_id, settings_json FROM ep_org_units ORDER BY name ASC LIMIT 1000`)
		.all<{ id: string; name: string; parent_id: string | null; settings_json: string }>();
	const groups = await env.DB
		.prepare(`SELECT id, name, settings_json FROM ep_org_groups ORDER BY name ASC LIMIT 1000`)
		.all<{ id: string; name: string; settings_json: string }>();
	const users = await env.DB
		.prepare(
			`SELECT id, email, name, role, is_primary_admin FROM users
			 WHERE deleted_at IS NULL ORDER BY email ASC LIMIT 1000`,
		)
		.all<{ id: string; email: string; name: string; role: string; is_primary_admin: number | boolean }>()
		.catch(() => ({ results: [] }));
	const userOrg = await env.DB
		.prepare(`SELECT user_id, ou_id FROM ep_user_org LIMIT 5000`)
		.all<{ user_id: string; ou_id: string }>();
	const memberships = await env.DB
		.prepare(`SELECT group_id, user_id FROM ep_org_group_members LIMIT 10000`)
		.all<{ group_id: string; user_id: string }>();
	const ouByUser = new Map((userOrg.results ?? []).map((r) => [r.user_id, r.ou_id]));
	const groupsByUser = new Map<string, string[]>();
	for (const row of memberships.results ?? []) {
		const list = groupsByUser.get(row.user_id) ?? [];
		list.push(row.group_id);
		groupsByUser.set(row.user_id, list);
	}
	const url = new URL(request.url);
	const effectiveFor = url.searchParams.get("effectiveFor");
	return NextResponse.json(
		{
			units: (units.results ?? []).map((u) => ({
				id: u.id,
				name: u.name,
				parentId: u.parent_id,
				settings: parseOrgSettings(u.settings_json),
			})),
			groups: (groups.results ?? []).map((g) => ({
				id: g.id,
				name: g.name,
				settings: parseOrgSettings(g.settings_json),
			})),
			users: (users.results ?? []).map((u) => ({
				id: u.id,
				email: u.email,
				name: u.name,
				role: u.role,
				isPrimaryAdmin: Boolean(u.is_primary_admin),
				ouId: ouByUser.get(u.id) ?? null,
				groupIds: groupsByUser.get(u.id) ?? [],
			})),
			...(effectiveFor
				? { effective: await effectiveSettingsForUser(env.DB, effectiveFor) }
				: {}),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

const settingsSchema = z
	.object({
		modules: z.record(z.string().max(40), z.boolean()).optional(),
		quotaBytes: z.number().int().min(0).nullable().optional(),
		aiEnabled: z.boolean().optional(),
		aiMonthlyTokenLimit: z.number().int().min(0).nullable().optional(),
		aiMonthlyCostLimitUsdMicros: z.number().int().min(0).nullable().optional(),
	})
	.optional();

const bodySchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("createUnit"),
		name: z.string().trim().min(1).max(120),
		parentId: z.string().max(191).nullable().optional(),
		settings: settingsSchema,
	}),
	z.object({
		action: z.literal("updateUnit"),
		id: z.string().min(1).max(191),
		name: z.string().trim().min(1).max(120).optional(),
		parentId: z.string().max(191).nullable().optional(),
		settings: settingsSchema,
	}),
	z.object({ action: z.literal("deleteUnit"), id: z.string().min(1).max(191) }),
	z.object({ action: z.literal("createGroup"), name: z.string().trim().min(1).max(120), settings: settingsSchema }),
	z.object({
		action: z.literal("updateGroup"),
		id: z.string().min(1).max(191),
		name: z.string().trim().min(1).max(120).optional(),
		settings: settingsSchema,
	}),
	z.object({ action: z.literal("deleteGroup"), id: z.string().min(1).max(191) }),
	z.object({
		action: z.literal("assignUser"),
		userId: z.string().min(1).max(191),
		ouId: z.string().max(191).nullable().optional(),
		groupIds: z.array(z.string().max(191)).max(100).optional(),
	}),
]);

/** True when making `parentId` the parent of `unitId` would create a cycle. */
async function wouldCycle(db: D1Database, unitId: string, parentId: string): Promise<boolean> {
	let cursor: string | null = parentId;
	const seen = new Set<string>();
	while (cursor && !seen.has(cursor) && seen.size < 100) {
		if (cursor === unitId) return true;
		seen.add(cursor);
		const row: { parent_id: string | null } | null = await db
			.prepare(`SELECT parent_id FROM ep_org_units WHERE id = ? LIMIT 1`)
			.bind(cursor)
			.first<{ parent_id: string | null }>()
			.catch(() => null);
		if (!row) return false;
		cursor = row.parent_id;
	}
	return seen.size >= 100;
}

export async function POST(request: Request) {
	const auth = await requirePrimary(request);
	if (auth.error) return auth.error;
	const { env, user } = auth;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 64 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(raw);
	if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
	await ensureOrgTables(env.DB);
	const now = Date.now();
	const body = parsed.data;
	const settingsJson = (settings: OrgSettings | undefined) =>
		JSON.stringify(parseOrgSettings(JSON.stringify(settings ?? {})));

	switch (body.action) {
		case "createUnit": {
			if (body.parentId) {
				const parent = await env.DB
					.prepare(`SELECT id FROM ep_org_units WHERE id = ? LIMIT 1`)
					.bind(body.parentId)
					.first();
				if (!parent) return NextResponse.json({ error: "Parent unit not found" }, { status: 404 });
			}
			const id = newId("ou");
			await env.DB
				.prepare(
					`INSERT INTO ep_org_units (id, name, parent_id, settings_json, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.bind(id, body.name, body.parentId ?? null, settingsJson(body.settings), now, now)
				.run();
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_unit_created", metadata: { unitId: id, name: body.name }, request });
			return NextResponse.json({ ok: true, id }, { status: 201 });
		}
		case "updateUnit": {
			const existing = await env.DB
				.prepare(`SELECT name, parent_id, settings_json FROM ep_org_units WHERE id = ? LIMIT 1`)
				.bind(body.id)
				.first<{ name: string; parent_id: string | null; settings_json: string }>();
			if (!existing) return NextResponse.json({ error: "Unit not found" }, { status: 404 });
			const parentId = body.parentId === undefined ? existing.parent_id : body.parentId;
			if (parentId && (await wouldCycle(env.DB, body.id, parentId))) {
				return NextResponse.json({ error: "That parent would create a cycle" }, { status: 400 });
			}
			await env.DB
				.prepare(`UPDATE ep_org_units SET name = ?, parent_id = ?, settings_json = ?, updated_at = ? WHERE id = ?`)
				.bind(
					body.name ?? existing.name,
					parentId,
					body.settings === undefined ? existing.settings_json : settingsJson(body.settings),
					now,
					body.id,
				)
				.run();
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_unit_updated", metadata: { unitId: body.id }, request });
			return NextResponse.json({ ok: true });
		}
		case "deleteUnit": {
			const children = await env.DB
				.prepare(`SELECT COUNT(*) AS total FROM ep_org_units WHERE parent_id = ?`)
				.bind(body.id)
				.first<{ total: number }>();
			if (Number(children?.total ?? 0) > 0) {
				return NextResponse.json({ error: "Unit has child units; move them first" }, { status: 400 });
			}
			await env.DB.prepare(`DELETE FROM ep_user_org WHERE ou_id = ?`).bind(body.id).run();
			const result = await env.DB.prepare(`DELETE FROM ep_org_units WHERE id = ?`).bind(body.id).run();
			if (!result.meta?.changes) return NextResponse.json({ error: "Unit not found" }, { status: 404 });
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_unit_deleted", metadata: { unitId: body.id }, request });
			return NextResponse.json({ ok: true });
		}
		case "createGroup": {
			const id = newId("ogrp");
			await env.DB
				.prepare(
					`INSERT INTO ep_org_groups (id, name, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
				)
				.bind(id, body.name, settingsJson(body.settings), now, now)
				.run();
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_group_created", metadata: { groupId: id, name: body.name }, request });
			return NextResponse.json({ ok: true, id }, { status: 201 });
		}
		case "updateGroup": {
			const existing = await env.DB
				.prepare(`SELECT name, settings_json FROM ep_org_groups WHERE id = ? LIMIT 1`)
				.bind(body.id)
				.first<{ name: string; settings_json: string }>();
			if (!existing) return NextResponse.json({ error: "Group not found" }, { status: 404 });
			await env.DB
				.prepare(`UPDATE ep_org_groups SET name = ?, settings_json = ?, updated_at = ? WHERE id = ?`)
				.bind(body.name ?? existing.name, body.settings === undefined ? existing.settings_json : settingsJson(body.settings), now, body.id)
				.run();
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_group_updated", metadata: { groupId: body.id }, request });
			return NextResponse.json({ ok: true });
		}
		case "deleteGroup": {
			await env.DB.prepare(`DELETE FROM ep_org_group_members WHERE group_id = ?`).bind(body.id).run();
			const result = await env.DB.prepare(`DELETE FROM ep_org_groups WHERE id = ?`).bind(body.id).run();
			if (!result.meta?.changes) return NextResponse.json({ error: "Group not found" }, { status: 404 });
			await recordAudit(env, { actorUserId: user.id, action: "admin.org_group_deleted", metadata: { groupId: body.id }, request });
			return NextResponse.json({ ok: true });
		}
		case "assignUser": {
			const target = await env.DB
				.prepare(`SELECT id FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1`)
				.bind(body.userId)
				.first()
				.catch(() => null);
			if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });
			if (body.ouId !== undefined) {
				if (body.ouId === null) {
					await env.DB.prepare(`DELETE FROM ep_user_org WHERE user_id = ?`).bind(body.userId).run();
				} else {
					const unit = await env.DB
						.prepare(`SELECT id FROM ep_org_units WHERE id = ? LIMIT 1`)
						.bind(body.ouId)
						.first();
					if (!unit) return NextResponse.json({ error: "Unit not found" }, { status: 404 });
					const existing = await env.DB
						.prepare(`SELECT user_id FROM ep_user_org WHERE user_id = ? LIMIT 1`)
						.bind(body.userId)
						.first();
					if (existing) {
						await env.DB
							.prepare(`UPDATE ep_user_org SET ou_id = ?, updated_at = ? WHERE user_id = ?`)
							.bind(body.ouId, now, body.userId)
							.run();
					} else {
						await env.DB
							.prepare(`INSERT INTO ep_user_org (user_id, ou_id, updated_at) VALUES (?, ?, ?)`)
							.bind(body.userId, body.ouId, now)
							.run();
					}
				}
			}
			if (body.groupIds !== undefined) {
				await env.DB.prepare(`DELETE FROM ep_org_group_members WHERE user_id = ?`).bind(body.userId).run();
				for (const groupId of new Set(body.groupIds)) {
					const group = await env.DB
						.prepare(`SELECT id FROM ep_org_groups WHERE id = ? LIMIT 1`)
						.bind(groupId)
						.first();
					if (!group) continue;
					await env.DB
						.prepare(`INSERT INTO ep_org_group_members (group_id, user_id, added_at) VALUES (?, ?, ?)`)
						.bind(groupId, body.userId, now)
						.run()
						.catch(() => undefined);
				}
			}
			await recordAudit(env, {
				actorUserId: user.id,
				targetUserId: body.userId,
				action: "admin.org_user_assigned",
				metadata: { ouId: body.ouId ?? "", groupCount: body.groupIds?.length ?? -1 },
				request,
			});
			return NextResponse.json({
				ok: true,
				effective: await effectiveSettingsForUser(env.DB, body.userId),
			});
		}
	}
}
