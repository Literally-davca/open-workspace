import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems, driveShares } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { getRequestLocale } from "@/lib/i18n/server";
import { isMindFile, mindDisplayName, mindTemplateDoc, MIND_TEMPLATE_IDS } from "@/lib/mind/model";
import { createMindFile, requireMindMutationOrigin, requireMindUser } from "@/lib/mind/server";

const createSchema = z.object({
	title: z.string().trim().max(200).optional(),
	template: z.enum(MIND_TEMPLATE_IDS as [string, ...string[]]).optional(),
	parentId: z.string().trim().min(1).nullable().optional(),
});

/** Mind maps the user owns or that are shared with them (Drive files). */
export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const { user } = auth;
	const db = getDb(env);

	const sharedRows = await db
		.select({ itemId: driveShares.itemId })
		.from(driveShares)
		.where(eq(driveShares.userId, user.id));
	const sharedIds = sharedRows.map((r) => r.itemId);

	const rows = await db
		.select()
		.from(driveItems)
		.where(
			and(
				eq(driveItems.kind, "file"),
				isNull(driveItems.trashedAt),
				isNull(driveItems.uploadId),
				sharedIds.length > 0
					? or(
							eq(driveItems.ownerId, user.id),
							inArray(driveItems.id, sharedIds),
							inArray(driveItems.parentId, sharedIds),
						)
					: eq(driveItems.ownerId, user.id),
			),
		)
		.orderBy(desc(driveItems.updatedAt))
		.limit(300);

	const maps = rows
		.filter((item) => isMindFile(item.name, item.contentType))
		.slice(0, 200)
		.map((item) => ({
			id: item.id,
			name: item.name,
			title: mindDisplayName(item.name),
			parentId: item.parentId,
			ownerId: item.ownerId,
			shared: item.ownerId !== user.id,
			size: item.size,
			url: `/mind/${item.id}`,
			updatedAt: item.updatedAt.toISOString(),
		}));
	return NextResponse.json({ maps }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireMindUser(env, request);
	if ("error" in auth) return auth.error;
	const originError = requireMindMutationOrigin(request);
	if (originError) return originError;
	const { user } = auth;
	if (!user.driveEnabled) {
		return NextResponse.json({ error: "Drive is disabled for this account" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const parsed = createSchema.safeParse(rawBody ?? {});
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid mind map payload" }, { status: 400 });
	}
	const template = (parsed.data.template ?? "blank") as (typeof MIND_TEMPLATE_IDS)[number];
	const doc = mindTemplateDoc(template, await getRequestLocale(), parsed.data.title);
	const created = await createMindFile(env, user, doc, parsed.data.parentId ?? null);
	if ("error" in created) return created.error;
	return NextResponse.json(
		{
			map: {
				id: created.id,
				name: created.name,
				title: mindDisplayName(created.name),
				url: `/mind/${created.id}`,
			},
		},
		{ status: 201 },
	);
}
