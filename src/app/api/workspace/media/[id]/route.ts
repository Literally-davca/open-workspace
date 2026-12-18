import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isDriveEncryptionError } from "@/lib/drive/encryption";
import {
	canReadWorkspaceMedia,
	getWorkspaceMediaRecord,
	readWorkspaceMediaBytes,
} from "@/lib/workspace/media";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const { id } = await params;
	const record = await getWorkspaceMediaRecord(env.DB, id);
	if (!record) {
		return new Response("Not found", { status: 404 });
	}

	const allowed = await canReadWorkspaceMedia(env, request, record);
	if (!allowed) {
		return new Response("Forbidden", { status: 403 });
	}

	let plain: Uint8Array | null;
	try {
		plain = await readWorkspaceMediaBytes(env, record);
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return NextResponse.json({ error: error.message }, { status: 503 });
		}
		throw error;
	}
	if (!plain) {
		return new Response("Not found", { status: 404 });
	}

	const headers: Record<string, string> = {
		"Content-Type": record.mimeType,
		"Cache-Control": "private, max-age=3600",
		"X-Content-Type-Options": "nosniff",
	};
	if (record.mimeType === "image/svg+xml") {
		headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
	}

	return new Response(Buffer.from(plain), { status: 200, headers });
}

export async function DELETE(request: Request, { params }: Params) {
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
	const { id } = await params;
	const record = await getWorkspaceMediaRecord(env.DB, id);
	if (!record) {
		return NextResponse.json({ error: "Not found" }, { status: 404 });
	}
	if (record.ownerId !== user.id) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	await env.BUCKET.delete(record.r2Key).catch(() => undefined);
	await env.DB.prepare(`DELETE FROM ep_workspace_media WHERE id = ?`).bind(id).run();
	return NextResponse.json({ ok: true });
}
