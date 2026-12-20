import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { DRIVE_AI_ERROR_STATUS, DriveAiError, runDriveAi } from "@/lib/drive/ai-call";
import { loadSelectedAiItems } from "@/lib/drive/ai-items";
import { isQuarantined } from "@/lib/scanning/store";
import { canEditDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { classifyDriveFile } from "@/lib/workspace/files";
import {
	HELP_ME_CREATE_MAX_PROMPT_CHARS,
	HELP_ME_CREATE_MAX_SOURCES,
	HELP_ME_CREATE_MAX_SOURCE_CHARS,
	helpMeCreateMarkdownToHtml,
	helpMeCreateSystemPrompt,
	helpMeCreateUserPrompt,
	sanitizeHelpMeCreateCitations,
	type HelpMeCreateSource,
} from "@/lib/workspace/help-me-create";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
	prompt: z.string().trim().min(1).max(HELP_ME_CREATE_MAX_PROMPT_CHARS),
	/** Sources the user explicitly picked; nothing else is read or cited. */
	sourceIds: z.array(z.string().min(1).max(128)).min(1).max(HELP_ME_CREATE_MAX_SOURCES),
	locale: z.string().trim().min(2).max(10).optional(),
});

/**
 * Docs "Help me create": drafts content from explicitly selected sources
 * only, with [S1]-style citations that are validated against that exact
 * selection before returning. The draft is not saved here; the editor
 * inserts it only after the user reviews it.
 */
export async function POST(request: Request, { params }: Params) {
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
	if (!(await isWorkspaceModuleEnabled(env.DB, "docs"))) {
		return NextResponse.json({ error: "disabled" }, { status: 403 });
	}
	const { id } = await params;
	const db = getDb(env);
	const doc = await getDriveItem(db, id);
	if (!doc || doc.kind !== "file" || classifyDriveFile(doc.name, doc.contentType) !== "doc") {
		return NextResponse.json({ error: "not_found" }, { status: 404 });
	}
	const role = await getDriveRole(db, user.id, doc);
	if (!canEditDrive(role)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
	if (await isQuarantined(env, doc.id)) return NextResponse.json({ error: "forbidden" }, { status: 403 });

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 32 * 1024);
	} catch {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(rawBody);
	if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

	const { loaded, skippedIds } = await loadSelectedAiItems(
		env,
		db,
		user.id,
		parsed.data.sourceIds,
		HELP_ME_CREATE_MAX_SOURCE_CHARS,
	);
	const sources: HelpMeCreateSource[] = loaded
		.filter((entry) => entry.row.kind === "file" && entry.item.text.trim())
		.map((entry) => ({ id: entry.row.id, name: entry.item.name, text: entry.item.text }));
	if (!sources.length) {
		return NextResponse.json({ error: "no_readable_sources", skippedIds }, { status: 422 });
	}

	try {
		const text = await runDriveAi(env, {
			userId: user.id,
			source: "docs_help_me_create",
			system: helpMeCreateSystemPrompt(parsed.data.locale ?? "en"),
			prompt: helpMeCreateUserPrompt(parsed.data.prompt, sources),
			maxOutputTokens: 3_000,
		});
		const sanitized = sanitizeHelpMeCreateCitations(text, sources);
		return NextResponse.json(
			{
				html: helpMeCreateMarkdownToHtml(sanitized.text),
				text: sanitized.text,
				citations: sanitized.citations,
				skippedIds,
			},
			{ headers: { "Cache-Control": "no-store" } },
		);
	} catch (error) {
		if (error instanceof DriveAiError) {
			return NextResponse.json({ error: error.code }, { status: DRIVE_AI_ERROR_STATUS[error.code] });
		}
		return NextResponse.json({ error: "provider_failed" }, { status: 502 });
	}
}
