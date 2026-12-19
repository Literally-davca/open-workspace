import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isDriveEncryptionError } from "@/lib/drive/encryption";
import {
	generateAiImageBytes,
	resolveImageGenerationCapability,
} from "@/lib/workspace/ai-image";
import {
	storeWorkspaceMedia,
	type WorkspaceMediaContextType,
} from "@/lib/workspace/media";
import { readJsonBody } from "@/lib/http/request";
import { isWorkspaceMediaContextEnabled } from "@/lib/workspace/modules";

const VALID_CONTEXTS = new Set<WorkspaceMediaContextType>([
	"doc",
	"sheet",
	"slide",
	"keep",
	"task",
	"chat",
	"form",
]);

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const cap = await resolveImageGenerationCapability(env);
	return NextResponse.json(
		{ available: cap.available, model: cap.model, provider: cap.provider },
		{ headers: { "Cache-Control": "private, max-age=30" } },
	);
}

export async function POST(request: Request) {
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

	const body = (await readJsonBody(request, 16 * 1024).catch(() => null)) as {
		prompt?: unknown;
		size?: unknown;
		contextType?: unknown;
		contextId?: unknown;
	} | null;
	const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
	if (!prompt) {
		return NextResponse.json({ error: "Missing prompt" }, { status: 400 });
	}
	if (prompt.length > 2000) {
		return NextResponse.json({ error: "Prompt is too long" }, { status: 400 });
	}

	const size =
		body?.size === "1536x1024" || body?.size === "1024x1536"
			? body.size
			: "1024x1024";
	const contextType =
		typeof body?.contextType === "string" &&
		VALID_CONTEXTS.has(body.contextType as WorkspaceMediaContextType)
			? (body.contextType as WorkspaceMediaContextType)
			: null;
	const contextId =
		typeof body?.contextId === "string" ? body.contextId.trim().slice(0, 128) : null;
	// Paid generation must not run for a disabled module (or with every
	// media-capable module off) just because the API was called directly.
	if (!(await isWorkspaceMediaContextEnabled(env.DB, contextType, contextId))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}

	try {
		const generated = await generateAiImageBytes(env, prompt, size);
		const record = await storeWorkspaceMedia(env, {
			ownerId: user.id,
			bytes: generated.bytes,
			mimeType: generated.mimeType,
			sourceKind: "ai_generated",
			altText: prompt.slice(0, 200),
			contextType,
			contextId,
		});
		return NextResponse.json(
			{
				id: record.id,
				url: `/api/workspace/media/${encodeURIComponent(record.id)}`,
				mimeType: record.mimeType,
				alt: record.altText ?? prompt.slice(0, 200),
				model: generated.model,
			},
			{ status: 201 },
		);
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return NextResponse.json({ error: error.message }, { status: 503 });
		}
		const message = error instanceof Error ? error.message : "Image generation failed";
		return NextResponse.json({ error: message }, { status: 400 });
	}
}
