import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { DRIVE_AI_ERROR_STATUS, DriveAiError, runDriveAi } from "@/lib/drive/ai-call";
import { loadSelectedAiItems } from "@/lib/drive/ai-items";
import {
	AI_ORGANIZE_MAX_ITEMS,
	AI_ORGANIZE_MAX_TEXT_CHARS,
	labelsSystemPrompt,
	labelsUserPrompt,
	organizeSystemPrompt,
	organizeUserPrompt,
	parseLabelProposals,
	parseOrganizeProposals,
	type AiOrganizeFolder,
} from "@/lib/drive/ai-organize";
import { listDriveLabels } from "@/lib/drive/labels";
import { readJsonBody } from "@/lib/http/request";

const bodySchema = z.object({
	mode: z.enum(["organize", "labels"]),
	/** The exact selection the user made; nothing outside it is ever read. */
	itemIds: z.array(z.string().min(1).max(128)).min(1).max(AI_ORGANIZE_MAX_ITEMS),
	locale: z.string().trim().min(2).max(10).optional(),
});

/**
 * AI organization / label classification proposals for explicitly selected
 * Drive items. This endpoint never mutates anything: it returns proposals
 * and the client applies only the ones the user confirms, through the
 * existing bulk/label endpoints (which re-check permissions per item).
 */
export async function POST(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (!user.driveEnabled) return NextResponse.json({ error: "forbidden" }, { status: 403 });

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	const { mode, itemIds } = parsed.data;
	const locale = parsed.data.locale ?? "en";
	const db = getDb(env);

	const { loaded, skippedIds } = await loadSelectedAiItems(env, db, user.id, itemIds, AI_ORGANIZE_MAX_TEXT_CHARS);
	if (!loaded.length) return NextResponse.json({ error: "not_found", skippedIds }, { status: 404 });
	const items = loaded.map((entry) => entry.item);

	try {
		if (mode === "labels") {
			const existing = await listDriveLabels(env.DB, user.id).catch(() => []);
			const text = await runDriveAi(env, {
				userId: user.id,
				source: "drive_ai_labels",
				system: labelsSystemPrompt(locale, existing.map((label) => label.name)),
				prompt: labelsUserPrompt(items),
				maxOutputTokens: 2_000,
			});
			return NextResponse.json(
				{ mode, proposals: parseLabelProposals(text, items), skippedIds },
				{ headers: { "Cache-Control": "no-store" } },
			);
		}

		// Move targets are the user's own folders only (bulk move is owner-only).
		const folderRows = await db
			.select({ id: driveItems.id, name: driveItems.name })
			.from(driveItems)
			.where(and(
				eq(driveItems.ownerId, user.id),
				eq(driveItems.kind, "folder"),
				isNull(driveItems.trashedAt),
				isNull(driveItems.uploadId),
			))
			.limit(200);
		const folders: AiOrganizeFolder[] = folderRows;
		const text = await runDriveAi(env, {
			userId: user.id,
			source: "drive_ai_organize",
			system: organizeSystemPrompt(locale),
			prompt: organizeUserPrompt(items, folders),
			maxOutputTokens: 2_500,
		});
		return NextResponse.json(
			{ mode, proposals: parseOrganizeProposals(text, items, folders), folders, skippedIds },
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		if (error instanceof DriveAiError) {
			return NextResponse.json({ error: error.code }, { status: DRIVE_AI_ERROR_STATUS[error.code] });
		}
		return NextResponse.json({ error: "provider_failed" }, { status: 502 });
	}
}
