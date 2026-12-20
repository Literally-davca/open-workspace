import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { isQuarantined } from "@/lib/scanning/store";
import { canEditDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { classifyDriveFile } from "@/lib/workspace/files";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import {
	MAX_AI_INPUT_CELLS,
	MAX_AI_INPUT_CHARS,
	MAX_AI_PROMPT_CHARS,
	MAX_SMART_FILL_ROWS,
	type SheetsAiErrorCode,
} from "@/lib/workspace/sheets-ai";
import { runSheetsAi, SheetsAiError, type SheetsAiRequest } from "@/lib/workspace/sheets-ai-server";

type Params = { params: Promise<{ id: string }> };

const cellValue = z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]);
const gridRow = z.array(cellValue).max(16);
const prompt = z.string().trim().min(1).max(MAX_AI_PROMPT_CHARS);

const requestSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("cell"),
		prompt,
		inputs: z
			.array(z.string().max(MAX_AI_INPUT_CHARS))
			.max(MAX_AI_INPUT_CELLS)
			.refine((inputs) => inputs.reduce((sum, value) => sum + value.length, 0) <= MAX_AI_INPUT_CHARS, "input too large"),
	}),
	z.object({
		kind: z.literal("smart-fill"),
		examples: z
			.array(z.object({ source: gridRow, target: z.string().trim().min(1).max(500) }))
			.min(1)
			.max(10),
		rows: z.array(gridRow).min(1).max(MAX_SMART_FILL_ROWS),
	}),
	z.object({ kind: z.literal("table"), prompt }),
	z.object({
		kind: z.literal("formula-repair"),
		cell: z.string().trim().min(1).max(40),
		formula: z.string().trim().min(2).max(2_000),
		errorText: z.string().trim().max(500).optional(),
		context: z.string().max(4_000).optional(),
	}),
	z.object({
		kind: z.literal("chart"),
		prompt,
		rangeText: z.string().trim().min(2).max(40),
		grid: z.array(gridRow).max(200),
	}),
]);

const bodySchema = z.object({
	locale: z.string().trim().min(2).max(10).optional(),
	request: requestSchema,
});

const ERROR_STATUS: Record<SheetsAiErrorCode, number> = {
	invalid_prompt: 400,
	prompt_too_long: 400,
	input_too_large: 413,
	disabled: 403,
	not_configured: 503,
	rate_limited: 429,
	empty: 502,
	invalid_proposal: 502,
	forbidden: 403,
	provider_failed: 502,
};

/**
 * Sheets AI for one spreadsheet: =AI cell evaluation, Smart Fill fallback and
 * table/chart generation. Only a signed-in user who may edit this exact file
 * can spend provider calls on it; viewers only ever see cached results the
 * editor stored in the workbook.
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
	if (!(await isWorkspaceModuleEnabled(env.DB, "sheets"))) {
		return NextResponse.json({ error: "disabled" }, { status: 403 });
	}

	const { id } = await params;
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || classifyDriveFile(item.name, item.contentType) !== "sheet") {
		return NextResponse.json({ error: "not_found" }, { status: 404 });
	}
	const role = await getDriveRole(db, user.id, item);
	if (!canEditDrive(role)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (await isQuarantined(env, item.id)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 512 * 1024);
	} catch {
		return NextResponse.json({ error: "invalid_prompt" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "invalid_prompt" }, { status: 400 });
	}

	try {
		const result = await runSheetsAi(env, {
			userId: user.id,
			locale: parsed.data.locale ?? "en",
			request: parsed.data.request as SheetsAiRequest,
		});
		return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		if (error instanceof SheetsAiError) {
			return NextResponse.json({ error: error.code }, { status: ERROR_STATUS[error.code] });
		}
		return NextResponse.json({ error: "provider_failed" }, { status: 502 });
	}
}
