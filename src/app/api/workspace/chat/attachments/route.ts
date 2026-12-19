import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	isDriveEncryptionError,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { RequestBodyTooLargeError } from "@/lib/http/errors";
import { readFormDataBody } from "@/lib/http/request";
import { newId } from "@/lib/ids";
import { scanAndRecord } from "@/lib/scanning/service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

export const MAX_CHAT_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

let ensuredChatAttachmentsTable = false;

export async function ensureChatAttachmentsTable(db: D1Database) {
	if (ensuredChatAttachmentsTable) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_chat_attachments (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				r2_key TEXT NOT NULL,
				filename TEXT NOT NULL,
				mime_type TEXT NOT NULL,
				size_bytes BIGINT NOT NULL,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	ensuredChatAttachmentsTable = true;
}

async function canAccessRoom(db: D1Database, roomId: string, userId: string): Promise<boolean> {
	if (roomId.startsWith("meet:")) {
		return isWorkspaceModuleEnabled(db, "meet");
	}
	const room = await db
		.prepare(`SELECT id, kind FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
		.bind(roomId)
		.first<{ id: string; kind: string }>();
	if (!room) return false;
	if (room.kind === "space") return true;
	const member = await db
		.prepare(`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
		.bind(roomId, userId)
		.first<{ user_id: string }>();
	return Boolean(member);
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

	let formData: FormData | null;
	try {
		formData = await readFormDataBody(request, MAX_CHAT_ATTACHMENT_BYTES + 64 * 1024);
	} catch (error) {
		if (error instanceof RequestBodyTooLargeError) {
			return NextResponse.json({ error: "File must be between 1 byte and 25 MB" }, { status: 413 });
		}
		formData = null;
	}
	const file = formData?.get("file");
	const roomId = typeof formData?.get("roomId") === "string" ? String(formData.get("roomId")).trim() : "";
	if (!(file instanceof File) || !roomId) {
		return NextResponse.json({ error: "Missing file or roomId" }, { status: 400 });
	}
	// Meet chat attachments (roomId "meet:<code>") reuse this store for
	// non-image files; they must work when OpenMeet is enabled even if
	// OpenChat is not, and vice versa.
	const moduleId = roomId.startsWith("meet:") ? "meet" : "chat";
	if (!(await isWorkspaceModuleEnabled(env.DB, moduleId))) {
		return NextResponse.json({ error: `${moduleId === "meet" ? "Meet" : "Chat"} module is disabled` }, { status: 403 });
	}
	if (!(await canAccessRoom(env.DB, roomId, user.id))) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}
	if (file.size === 0 || file.size > MAX_CHAT_ATTACHMENT_BYTES) {
		return NextResponse.json({ error: "File must be between 1 byte and 25 MB" }, { status: 413 });
	}

	const raw = new Uint8Array(await file.arrayBuffer());
	const id = newId("catt");
	const safeName = file.name.replace(/[\r\n/\\]/g, "_").slice(0, 180) || "attachment";
	const mimeType = file.type || "application/octet-stream";

	// Antivirus scan if configured
	const scan = await scanAndRecord(env, {
		source: "drive-upload",
		sourceId: id,
		ownerId: user.id,
		filename: safeName,
		bytes: raw,
		contentType: mimeType,
	}).catch(() => null);
	if (scan?.verdict === "malicious") {
		return NextResponse.json({ error: "File blocked by security scanner" }, { status: 422 });
	}

	let stored: Uint8Array;
	try {
		const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
		stored = shouldEncryptDriveForUser(policy, user.id) ? encryptDriveBytes(raw, env) : raw;
	} catch (error) {
		if (isDriveEncryptionError(error)) {
			return NextResponse.json({ error: error.message }, { status: 503 });
		}
		throw error;
	}

	const r2Key = `chat-attachments/${roomId}/${id}`;
	await env.BUCKET.put(r2Key, stored, { httpMetadata: { contentType: mimeType } });

	await ensureChatAttachmentsTable(env.DB);
	await env.DB.prepare(
		`INSERT INTO ep_chat_attachments (id, room_id, owner_id, r2_key, filename, mime_type, size_bytes, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(id, roomId, user.id, r2Key, safeName, mimeType, raw.byteLength, Date.now())
		.run();

	return NextResponse.json(
		{
			id,
			url: `/api/workspace/chat/attachments/${encodeURIComponent(id)}?name=${encodeURIComponent(safeName)}`,
			filename: safeName,
			mimeType,
			sizeBytes: raw.byteLength,
		},
		{ status: 201 },
	);
}
