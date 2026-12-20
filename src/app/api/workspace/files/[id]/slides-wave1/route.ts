import { generateText } from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { getAgentModel } from "@/lib/agent/model";
import { getAgentEnabled } from "@/lib/agent/provider";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { recordAiUsage } from "@/lib/ai/usage";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { canEditDrive } from "@/lib/drive/utils";
import { readJsonBody } from "@/lib/http/request";
import { isQuarantined } from "@/lib/scanning/store";
import { classifyDriveFile, extractSlidesFromPptx, sanitizeSlides } from "@/lib/workspace/files";
import { generateRoomCode } from "@/lib/workspace/livekit";
import { upsertMeetRoom } from "@/lib/workspace/meet-rooms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { decryptAgileOoxml, isEncryptedOoxml, PptxDecryptError } from "@/lib/workspace/pptx-crypto";
import { readWorkspaceFileForUser } from "@/lib/workspace/sheets-wave1-server";
import {
	deckSourceText,
	diffDecks,
	MAX_SLIDES_AI_PROMPT_CHARS,
	MAX_SLIDES_AI_SOURCE_CHARS,
	parseSlidesAiProposal,
	sanitizeSlidesAiSources,
	slidesAiSystemPrompt,
	slidesAiUserPrompt,
} from "@/lib/workspace/slides-wave1";

type Params = { params: Promise<{ id: string }> };

const slideSchema = z
	.object({
		id: z.string().min(1).max(128),
		title: z.string().max(10_000),
		body: z.string().max(100_000),
		notes: z.string().max(100_000),
		bg: z.enum(["dark", "light", "blue", "emerald", "amber", "violet"]),
	})
	.passthrough();

const bodySchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("ai-deck"),
		prompt: z.string().trim().min(1).max(MAX_SLIDES_AI_PROMPT_CHARS),
		locale: z.string().trim().min(2).max(10).optional(),
		slides: z.array(slideSchema).min(1).max(200),
		sources: z.object({
			deck: z.boolean(),
			notes: z.boolean(),
			fileIds: z.array(z.string().max(128)).max(5),
		}),
	}),
	z.object({
		kind: z.literal("unlock-pptx"),
		// Used once for decryption, never stored or logged.
		password: z.string().min(1).max(512),
	}),
	z.object({
		kind: z.literal("meet-present"),
		title: z.string().trim().min(1).max(160),
	}),
]);

async function resolveSlidesFile(env: CloudflareEnv, request: Request, id: string) {
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) } as const;
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "slides"))) {
		return { error: NextResponse.json({ error: "disabled" }, { status: 403 }) } as const;
	}
	const db = getDb(env);
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || classifyDriveFile(item.name, item.contentType) !== "slide") {
		return { error: NextResponse.json({ error: "not_found" }, { status: 404 }) } as const;
	}
	const role = await getDriveRole(db, user.id, item);
	if (!canEditDrive(role)) {
		return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
	}
	if (await isQuarantined(env, item.id)) {
		return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
	}
	return { user, item } as const;
}

/** Whether this deck is a password-encrypted PPTX the editor should unlock. */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const resolved = await resolveSlidesFile(env, request, id);
	if ("error" in resolved) return resolved.error;
	const file = await readWorkspaceFileForUser(env, resolved.user.id, id);
	return NextResponse.json(
		{ encryptedPptx: file ? isEncryptedOoxml(file.bytes) : false },
		{ headers: { "Cache-Control": "no-store" } },
	);
}

/** Plain text of a selected source file, capped; access already checked. */
function sourceFileText(name: string, contentType: string, bytes: Uint8Array): string {
	const kind = classifyDriveFile(name, contentType);
	const text = new TextDecoder().decode(bytes);
	if (kind === "slide") {
		return deckSourceText(extractSlidesFromPptx(bytes, name), false);
	}
	if (kind === "sheet") {
		try {
			const workbook = JSON.parse(text) as {
				sheets?: Record<string, { name?: string; cellData?: Record<string, Record<string, { v?: unknown }>> }>;
			};
			const lines: string[] = [];
			for (const sheet of Object.values(workbook.sheets ?? {})) {
				lines.push(`Sheet: ${sheet.name ?? ""}`);
				const rows = Object.entries(sheet.cellData ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
				for (const [, cols] of rows.slice(0, 200)) {
					const cells = Object.entries(cols)
						.sort((a, b) => Number(a[0]) - Number(b[0]))
						.map(([, cell]) => (cell?.v === null || cell?.v === undefined ? "" : String(cell.v)));
					if (cells.some((cell) => cell.trim())) lines.push(cells.join(" | "));
				}
			}
			return lines.join("\n").slice(0, MAX_SLIDES_AI_SOURCE_CHARS);
		} catch {
			return "";
		}
	}
	// Docs are HTML; other text files pass through. Tags become line breaks.
	return text
		.replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/[ \t]+/g, " ")
		.slice(0, MAX_SLIDES_AI_SOURCE_CHARS);
}

/**
 * Slides wave 1 for one presentation:
 *  - ai-deck: edit the whole deck from a prompt, using ONLY the sources the
 *    user selected (deck / notes / picked workspace files, each re-checked
 *    for access). Returns a proposal + change overview; nothing is saved
 *    until the user confirms in the editor (which also keeps an undo copy
 *    and the normal version history records the applied save).
 *  - unlock-pptx: decrypt an agile-encrypted PPTX with a one-time password.
 *  - meet-present: create a Meet room for presenting this deck.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	const { id } = await params;
	const resolved = await resolveSlidesFile(env, request, id);
	if ("error" in resolved) return resolved.error;
	const { user, item } = resolved;

	let rawBody: unknown;
	try {
		rawBody = await readJsonBody(request, 2 * 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const parsed = bodySchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	}
	const body = parsed.data;

	if (body.kind === "unlock-pptx") {
		const file = await readWorkspaceFileForUser(env, user.id, id);
		if (!file || !isEncryptedOoxml(file.bytes)) {
			return NextResponse.json({ error: "not_encrypted" }, { status: 400 });
		}
		try {
			const plain = await decryptAgileOoxml(file.bytes, body.password);
			const slides = extractSlidesFromPptx(plain, item.name);
			return NextResponse.json(
				{ kind: "unlock-pptx", slides },
				{ headers: { "Cache-Control": "no-store" } },
			);
		} catch (error) {
			if (error instanceof PptxDecryptError) {
				return NextResponse.json(
					{ error: error.code },
					{ status: error.code === "wrong_password" ? 403 : 400 },
				);
			}
			return NextResponse.json({ error: "corrupt" }, { status: 400 });
		}
	}

	if (body.kind === "meet-present") {
		if (!(await isWorkspaceModuleEnabled(env.DB, "meet"))) {
			return NextResponse.json({ error: "meet_disabled" }, { status: 403 });
		}
		const code = generateRoomCode();
		await upsertMeetRoom(env.DB, { code, title: body.title, hostUserId: user.id, allowGuests: true });
		return NextResponse.json(
			{ kind: "meet-present", code, joinPath: `/meet/${code}` },
			{ headers: { "Cache-Control": "no-store" } },
		);
	}

	// ai-deck
	const currentSlides = sanitizeSlides(body.slides);
	if (!currentSlides) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
	const sources = sanitizeSlidesAiSources(body.sources);
	if (!sources.deck && sources.fileIds.length === 0) {
		return NextResponse.json({ error: "no_sources" }, { status: 400 });
	}
	const sourceBlocks: { label: string; text: string }[] = [];
	if (sources.deck) {
		sourceBlocks.push({
			label: "current presentation",
			text: deckSourceText(currentSlides, sources.notes),
		});
	}
	for (const fileId of sources.fileIds) {
		if (fileId === id) continue;
		const file = await readWorkspaceFileForUser(env, user.id, fileId);
		if (!file) return NextResponse.json({ error: "source_forbidden" }, { status: 403 });
		if (await isQuarantined(env, file.item.id)) {
			return NextResponse.json({ error: "source_forbidden" }, { status: 403 });
		}
		const text = sourceFileText(file.item.name, file.item.contentType, file.bytes);
		if (text.trim()) sourceBlocks.push({ label: file.item.name, text });
	}
	if (sourceBlocks.length === 0) return NextResponse.json({ error: "no_sources" }, { status: 400 });

	if (!(await getAgentEnabled(env))) return NextResponse.json({ error: "disabled" }, { status: 403 });
	if (!(await allowAgentRequest(env, `slides-ai:${user.id}`))) {
		return NextResponse.json({ error: "rate_limited" }, { status: 429 });
	}
	const selection = await getAgentModel(env);
	if (!selection) return NextResponse.json({ error: "not_configured" }, { status: 503 });

	let text: string;
	try {
		const generated = await generateText({
			model: selection.model,
			system: slidesAiSystemPrompt(body.locale ?? "en"),
			prompt: slidesAiUserPrompt(body.prompt, sourceBlocks),
			maxOutputTokens: 8_000,
			onStepFinish: async ({ usage }) => {
				await recordAiUsage({ env, details: selection, usage, source: "slides_ai" });
			},
		});
		text = generated.text.trim();
	} catch {
		return NextResponse.json({ error: "provider_failed" }, { status: 502 });
	}
	const proposal = parseSlidesAiProposal(text);
	if (!proposal) return NextResponse.json({ error: "invalid_proposal" }, { status: 502 });
	// Preserve shapes/charts/images of kept slides the model cannot see or
	// reproduce: a text edit must not silently strip deck objects.
	const beforeById = new Map(currentSlides.map((slide) => [slide.id, slide]));
	for (const slide of proposal.slides) {
		const prev = beforeById.get(slide.id);
		if (!prev) continue;
		if (!slide.shapes && prev.shapes) slide.shapes = prev.shapes;
		if (!slide.charts && prev.charts) slide.charts = prev.charts;
		if (!slide.imageUrl && prev.imageUrl) slide.imageUrl = prev.imageUrl;
	}
	return NextResponse.json(
		{
			kind: "ai-deck",
			summary: proposal.summary,
			slides: proposal.slides,
			changes: diffDecks(currentSlides, proposal.slides),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}
