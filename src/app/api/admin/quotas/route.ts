import { isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { driveItems, users } from "@/db/schema";
import { assertPrimaryAdmin } from "@/lib/auth/admin";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";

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
			})),
			sharedDrives,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
