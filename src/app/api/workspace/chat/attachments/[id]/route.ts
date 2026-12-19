import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { decryptDriveBytes, isDriveEncryptionError } from "@/lib/drive/encryption";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureChatAttachmentsTable } from "../route";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return new Response("Unauthorized", { status: 401 });
	}
	await ensureChatAttachmentsTable(env.DB);
	const { id } = await params;

	const row = await env.DB.prepare(
		`SELECT id, room_id, owner_id, r2_key, filename, mime_type, size_bytes
		 FROM ep_chat_attachments WHERE id = ? LIMIT 1`,
	)
		.bind(id)
		.first<{
			id: string;
			room_id: string;
			owner_id: string;
			r2_key: string;
			filename: string;
			mime_type: string;
			size_bytes: number;
		}>();
	if (!row) return new Response("Not found", { status: 404 });

	// Same module gate as the upload route: Meet attachments need Meet,
	// chat attachments need Chat — disabling the module closes downloads too.
	const moduleId = row.room_id.startsWith("meet:") ? "meet" : "chat";
	if (!(await isWorkspaceModuleEnabled(env.DB, moduleId))) {
		return new Response("Forbidden", { status: 403 });
	}

	// Verify room access (OpenMeet attachments use room_id "meet:<code>")
	if (!row.room_id.startsWith("meet:")) {
		const room = await env.DB.prepare(`SELECT id, kind FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
			.bind(row.room_id)
			.first<{ id: string; kind: string }>();
		if (!room) return new Response("Not found", { status: 404 });
		if (room.kind !== "space") {
			const member = await env.DB.prepare(
				`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`,
			)
				.bind(row.room_id, user.id)
				.first();
			if (!member) return new Response("Forbidden", { status: 403 });
		}
	}

	const obj = await env.BUCKET.get(row.r2_key);
	if (!obj) return new Response("Not found", { status: 404 });

	let plain: Uint8Array;
	try {
		plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return NextResponse.json({ error: error.message }, { status: 503 });
		}
		throw error;
	}

	const isInlineImage = row.mime_type.startsWith("image/") && row.mime_type !== "image/svg+xml";
	const safeFilename = row.filename.replace(/["\\\r\n]/g, "_");
	return new Response(Buffer.from(plain), {
		status: 200,
		headers: {
			"Content-Type": row.mime_type || "application/octet-stream",
			"Content-Disposition": `${isInlineImage ? "inline" : "attachment"}; filename="${safeFilename}"`,
			"Cache-Control": "private, max-age=3600",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		},
	});
}
