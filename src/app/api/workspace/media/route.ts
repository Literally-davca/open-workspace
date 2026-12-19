import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isDriveEncryptionError } from "@/lib/drive/encryption";
import {
	copyDriveImageToWorkspaceMedia,
	ingestRemoteImageToWorkspaceMedia,
	listUserMediaAndDriveImages,
	MAX_WORKSPACE_MEDIA_BYTES,
	RemoteImageError,
	storeWorkspaceMedia,
	type WorkspaceMediaContextType,
} from "@/lib/workspace/media";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { readFormDataBody, readJsonBody } from "@/lib/http/request";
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

function parseContextType(value: unknown): WorkspaceMediaContextType | null {
	if (typeof value !== "string") return null;
	return VALID_CONTEXTS.has(value as WorkspaceMediaContextType)
		? (value as WorkspaceMediaContextType)
		: null;
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	// The picker list needs at least one media-capable module, same gate
	// as a context-less upload below.
	if (!(await isWorkspaceMediaContextEnabled(env.DB, null, null))) {
		return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
	}
	const q = new URL(request.url).searchParams.get("q") ?? "";
	const result = await listUserMediaAndDriveImages(env, user.id, q);
	return NextResponse.json(result, {
		headers: { "Cache-Control": "no-store" },
	});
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

	const contentType = request.headers.get("content-type") ?? "";
	try {
		if (contentType.includes("multipart/form-data")) {
			const formData = await readFormDataBody(request, MAX_WORKSPACE_MEDIA_BYTES + 64 * 1024);
			const file = formData.get("file");
			if (!(file instanceof File)) {
				return NextResponse.json({ error: "Missing image file" }, { status: 400 });
			}
			if (file.size > MAX_WORKSPACE_MEDIA_BYTES) {
				return NextResponse.json({ error: "Image exceeds 10 MB limit" }, { status: 413 });
			}
			const alt = typeof formData.get("alt") === "string" ? String(formData.get("alt")).trim().slice(0, 300) : file.name.slice(0, 300);
			const contextType = parseContextType(formData.get("contextType"));
			const contextId = typeof formData.get("contextId") === "string" ? String(formData.get("contextId")).trim().slice(0, 128) : null;
			if (!(await isWorkspaceMediaContextEnabled(env.DB, contextType, contextId))) {
				return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
			}

			const record = await storeWorkspaceMedia(env, {
				ownerId: user.id,
				bytes: new Uint8Array(await file.arrayBuffer()),
				mimeType: file.type || "image/png",
				sourceKind: "upload",
				altText: alt || null,
				contextType,
				contextId,
			});
			return NextResponse.json(
				{
					id: record.id,
					url: `/api/workspace/media/${encodeURIComponent(record.id)}`,
					mimeType: record.mimeType,
					sizeBytes: record.sizeBytes,
					alt: record.altText ?? "",
				},
				{ status: 201 },
			);
		}

		const body = (await readJsonBody(request, 16 * 1024).catch(() => null)) as Record<string, unknown> | null;
		if (!body) {
			return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
		}
		const mode = String(body.mode ?? "");
		const contextType = parseContextType(body.contextType);
		const contextId = typeof body.contextId === "string" ? body.contextId.trim().slice(0, 128) : null;
		if (!(await isWorkspaceMediaContextEnabled(env.DB, contextType, contextId))) {
			return NextResponse.json({ error: "This module is disabled" }, { status: 403 });
		}
		const alt = typeof body.alt === "string" ? body.alt.trim().slice(0, 300) : null;

		if (mode === "url" || mode === "web_search") {
			const url = typeof body.url === "string" ? body.url.trim() : "";
			if (!url) {
				return NextResponse.json({ error: "Missing image URL" }, { status: 400 });
			}
			const requestOrigin = new URL(request.url).origin;
			const record = await ingestRemoteImageToWorkspaceMedia(env, {
				ownerId: user.id,
				url,
				blockedOrigins: [requestOrigin],
				sourceKind: mode === "web_search" ? "web_search" : "url",
				altText: alt,
				contextType,
				contextId,
			});
			return NextResponse.json(
				{
					id: record.id,
					url: `/api/workspace/media/${encodeURIComponent(record.id)}`,
					mimeType: record.mimeType,
					sizeBytes: record.sizeBytes,
					alt: record.altText ?? "",
				},
				{ status: 201 },
			);
		}

		if (mode === "drive") {
			const driveItemId = typeof body.driveItemId === "string" ? body.driveItemId.trim() : "";
			if (!driveItemId) {
				return NextResponse.json({ error: "Missing driveItemId" }, { status: 400 });
			}
			const record = await copyDriveImageToWorkspaceMedia(env, {
				userId: user.id,
				driveItemId,
				contextType,
				contextId,
				altText: alt,
			});
			return NextResponse.json(
				{
					id: record.id,
					url: `/api/workspace/media/${encodeURIComponent(record.id)}`,
					mimeType: record.mimeType,
					sizeBytes: record.sizeBytes,
					alt: record.altText ?? "",
				},
				{ status: 201 },
			);
		}

		return NextResponse.json({ error: "Unsupported upload mode" }, { status: 400 });
	} catch (error) {
		if (error instanceof RequestBodyTooLargeError) {
			return NextResponse.json({ error: "Image exceeds 10 MB limit" }, { status: 413 });
		}
		if (error instanceof RemoteImageError) {
			return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
		}
		if (isDriveEncryptionError(error)) {
			return NextResponse.json({ error: error.message }, { status: 503 });
		}
		const message = error instanceof Error ? error.message : "Failed to store image";
		const status = message.includes("10 MB") ? 413 : message === "Forbidden" ? 403 : 400;
		return NextResponse.json({ error: message }, { status });
	}
}
