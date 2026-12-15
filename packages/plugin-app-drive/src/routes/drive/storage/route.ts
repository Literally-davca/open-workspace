import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { driveItems } from "@mailflare/plugin-sdk/host/db/schema";
import { authorizeDrive } from "../../../system/lib/drive/auth";
import { DRIVE_CATEGORIES, driveCategoryCondition } from "../../../system/lib/drive/categories";
import { getDriveStorageLimit, getDriveStorageUsed } from "@mailflare/plugin-sdk/host/lib/drive/storage";
import { toDriveItemDtos } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/**
 * The caller's storage at a glance: real quota usage, a breakdown by file category,
 * how much sits in the trash, and their largest files. Only their own items count,
 * matching getDriveStorageUsed.
 */
async function getHandler(request: Request) {
	const auth = await authorizeDrive(request);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const ownFiles = and(eq(driveItems.ownerId, user.id), eq(driveItems.kind, "file"), isNull(driveItems.uploadId));

	const byCategory: { category: (typeof DRIVE_CATEGORIES)[number]; size: number; count: number }[] = [];
	for (const category of DRIVE_CATEGORIES) {
		const [row] = await db
			.select({ total: sql<number>`coalesce(sum(${driveItems.size}), 0)`, count: sql<number>`count(*)` })
			.from(driveItems)
			.where(and(ownFiles, driveCategoryCondition(category)));
		byCategory.push({ category, size: Number(row?.total ?? 0), count: Number(row?.count ?? 0) });
	}
	const [trashed] = await db
		.select({ total: sql<number>`coalesce(sum(${driveItems.size}), 0)`, count: sql<number>`count(*)` })
		.from(driveItems)
		.where(and(ownFiles, isNotNull(driveItems.trashedAt)));
	const largest = await db.select().from(driveItems)
		.where(and(ownFiles, isNull(driveItems.trashedAt)))
		.orderBy(desc(driveItems.size))
		.limit(10);

	return NextResponse.json({
		used: await getDriveStorageUsed(db, user.id),
		limit: await getDriveStorageLimit(env),
		byCategory,
		trashed: { size: Number(trashed?.total ?? 0), count: Number(trashed?.count ?? 0) },
		largest: await toDriveItemDtos(db, largest, user.id),
	});
}

export const GET = appGate("app-drive", getHandler);
