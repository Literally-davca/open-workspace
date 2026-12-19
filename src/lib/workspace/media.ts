import { getDb } from "@/db";
import { driveItems } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import {
	decryptDriveBytes,
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { resolveShareEditorSession } from "@/lib/drive/share-links";
import { newId } from "@/lib/ids";
import { fetchRemoteImage, RemoteImageError } from "@/lib/remote-images/fetch";
import { eq } from "drizzle-orm";

export const MAX_WORKSPACE_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
	"image/avif",
	"image/svg+xml",
]);

export type WorkspaceMediaSourceKind =
	| "upload"
	| "url"
	| "web_search"
	| "drive"
	| "ai_generated";

export type WorkspaceMediaContextType =
	| "doc"
	| "sheet"
	| "slide"
	| "keep"
	| "task"
	| "chat"
	| "form";

export type WorkspaceMediaRecord = {
	id: string;
	ownerId: string;
	r2Key: string;
	mimeType: string;
	sizeBytes: number;
	width: number | null;
	height: number | null;
	sourceKind: WorkspaceMediaSourceKind;
	sourceUrl: string | null;
	altText: string | null;
	contextType: WorkspaceMediaContextType | null;
	contextId: string | null;
	createdAt: number;
};

let ensuredTable = false;

export async function ensureWorkspaceMediaTable(db: D1Database): Promise<void> {
	if (ensuredTable) return;
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_workspace_media (
				id TEXT PRIMARY KEY,
				owner_id TEXT NOT NULL,
				r2_key TEXT NOT NULL,
				mime_type TEXT NOT NULL,
				size_bytes BIGINT NOT NULL,
				width INTEGER,
				height INTEGER,
				source_kind TEXT NOT NULL,
				source_url TEXT,
				alt_text TEXT,
				context_type TEXT,
				context_id TEXT,
				created_at BIGINT NOT NULL
			)`,
		)
		.run();
	await db
		.prepare(
			`CREATE INDEX IF NOT EXISTS idx_ep_workspace_media_owner
			 ON ep_workspace_media (owner_id, created_at DESC)`,
		)
		.run()
		.catch(() => undefined);
	ensuredTable = true;
}

/**
 * Sanitizes an SVG string by stripping active content: <script>, <foreignObject>,
 * inline event handlers (on*), and javascript:/data:text/html URIs.
 */
export function sanitizeSvgBytes(raw: Uint8Array): Uint8Array {
	const text = new TextDecoder("utf-8", { fatal: false }).decode(raw);
	if (!/<svg[\s>]/i.test(text)) {
		throw new Error("Invalid SVG image");
	}
	let cleaned = text
		// Strip XML/HTML comments that could hide tags
		.replace(/<!--[\s\S]*?-->/g, "")
		// Remove script, foreignObject, iframe, object, embed, audio, video elements
		.replace(/<\s*(script|foreignObject|iframe|object|embed)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
		.replace(/<\s*(script|foreignObject|iframe|object|embed)\b[^>]*\/?>/gi, "")
		// Remove event handler attributes (onload, onclick, onerror, ...)
		.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
		// Neutralize javascript:, vbscript:, data:text/html in href / xlink:href / src
		.replace(
			/\s+((?:xlink:)?href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html)[^"]*"|'\s*(?:javascript|vbscript|data:text\/html)[^']*')/gi,
			"",
		)
		// Strip CSS expression() / url(javascript:...)
		.replace(/expression\s*\([^)]*\)/gi, "")
		.replace(/url\s*\(\s*["']?\s*javascript:[^)]*\)/gi, "");

	// Strip external entity declarations if any
	cleaned = cleaned.replace(/<!DOCTYPE[\s\S]*?>/gi, "").replace(/<!ENTITY[\s\S]*?>/gi, "");

	return new TextEncoder().encode(cleaned);
}

/** Basic magic-byte check for raster formats; SVG is validated via sanitizeSvgBytes. */
export function detectImageMimeFromBytes(bytes: Uint8Array, declaredMime: string): string | null {
	const mime = declaredMime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
	if (bytes.length < 4) return null;

	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47
	) {
		return "image/png";
	}
	// JPEG: FF D8 FF
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	// GIF: GIF87a / GIF89a
	if (
		bytes.length >= 6 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38
	) {
		return "image/gif";
	}
	// WEBP: RIFF....WEBP
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
	// AVIF: ....ftypavif / ....ftypavis
	if (
		bytes.length >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70
	) {
		const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
		if (brand === "avif" || brand === "avis" || brand === "mif1") {
			return "image/avif";
		}
	}
	// SVG (XML/text)
	if (mime === "image/svg+xml") {
		const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 512));
		if (/<svg[\s>]/i.test(head)) return "image/svg+xml";
	}
	return null;
}

export async function storeWorkspaceMedia(
	env: CloudflareEnv,
	input: {
		ownerId: string;
		bytes: Uint8Array;
		mimeType: string;
		sourceKind: WorkspaceMediaSourceKind;
		sourceUrl?: string | null;
		altText?: string | null;
		contextType?: WorkspaceMediaContextType | null;
		contextId?: string | null;
		width?: number | null;
		height?: number | null;
	},
): Promise<WorkspaceMediaRecord> {
	await ensureWorkspaceMediaTable(env.DB);
	if (input.bytes.byteLength === 0) {
		throw new Error("Empty image");
	}
	if (input.bytes.byteLength > MAX_WORKSPACE_MEDIA_BYTES) {
		throw new Error("Image exceeds 10 MB limit");
	}

	const detected = detectImageMimeFromBytes(input.bytes, input.mimeType);
	if (!detected || !ALLOWED_MEDIA_MIME_TYPES.has(detected)) {
		throw new Error("Unsupported or invalid image format");
	}

	const finalBytes = detected === "image/svg+xml" ? sanitizeSvgBytes(input.bytes) : input.bytes;
	const id = newId("wmed");
	const r2Key = `workspace-media/${input.ownerId}/${id}`;

	const policy = await getDriveEncryptionPolicy(env.DB, { forWrite: true });
	const stored = shouldEncryptDriveForUser(policy, input.ownerId)
		? encryptDriveBytes(finalBytes, env)
		: finalBytes;

	await env.BUCKET.put(r2Key, stored, {
		httpMetadata: { contentType: detected },
	});

	const now = Date.now();
	await env.DB.prepare(
		`INSERT INTO ep_workspace_media
		 (id, owner_id, r2_key, mime_type, size_bytes, width, height, source_kind, source_url, alt_text, context_type, context_id, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			id,
			input.ownerId,
			r2Key,
			detected,
			finalBytes.byteLength,
			input.width ?? null,
			input.height ?? null,
			input.sourceKind,
			input.sourceUrl ?? null,
			input.altText ?? null,
			input.contextType ?? null,
			input.contextId ?? null,
			now,
		)
		.run();

	return {
		id,
		ownerId: input.ownerId,
		r2Key,
		mimeType: detected,
		sizeBytes: finalBytes.byteLength,
		width: input.width ?? null,
		height: input.height ?? null,
		sourceKind: input.sourceKind,
		sourceUrl: input.sourceUrl ?? null,
		altText: input.altText ?? null,
		contextType: input.contextType ?? null,
		contextId: input.contextId ?? null,
		createdAt: now,
	};
}

export async function ingestRemoteImageToWorkspaceMedia(
	env: CloudflareEnv,
	input: {
		ownerId: string;
		url: string;
		blockedOrigins?: string[];
		sourceKind?: "url" | "web_search";
		altText?: string | null;
		contextType?: WorkspaceMediaContextType | null;
		contextId?: string | null;
	},
): Promise<WorkspaceMediaRecord> {
	const fetched = await fetchRemoteImage(input.url, {
		blockedOrigins: input.blockedOrigins,
		maxBytes: MAX_WORKSPACE_MEDIA_BYTES,
	});
	return storeWorkspaceMedia(env, {
		ownerId: input.ownerId,
		bytes: fetched.body,
		mimeType: fetched.contentType,
		sourceKind: input.sourceKind ?? "url",
		sourceUrl: input.url.slice(0, 2000),
		altText: input.altText ?? null,
		contextType: input.contextType ?? null,
		contextId: input.contextId ?? null,
	});
}

export async function getWorkspaceMediaRecord(
	db: D1Database,
	id: string,
): Promise<WorkspaceMediaRecord | null> {
	await ensureWorkspaceMediaTable(db);
	const row = await db
		.prepare(
			`SELECT id, owner_id, r2_key, mime_type, size_bytes, width, height, source_kind, source_url, alt_text, context_type, context_id, created_at
			 FROM ep_workspace_media WHERE id = ?`,
		)
		.bind(id)
		.first<Record<string, unknown>>();
	if (!row) return null;
	return {
		id: String(row.id),
		ownerId: String(row.owner_id),
		r2Key: String(row.r2_key),
		mimeType: String(row.mime_type),
		sizeBytes: Number(row.size_bytes),
		width: row.width == null ? null : Number(row.width),
		height: row.height == null ? null : Number(row.height),
		sourceKind: String(row.source_kind) as WorkspaceMediaSourceKind,
		sourceUrl: row.source_url == null ? null : String(row.source_url),
		altText: row.alt_text == null ? null : String(row.alt_text),
		contextType: row.context_type == null ? null : (String(row.context_type) as WorkspaceMediaContextType),
		contextId: row.context_id == null ? null : String(row.context_id),
		createdAt: Number(row.created_at),
	};
}

export async function canReadWorkspaceMedia(
	env: CloudflareEnv,
	request: Request,
	record: WorkspaceMediaRecord,
): Promise<boolean> {
	const user = await getCurrentUser(env, request).catch(() => null);
	if (user && user.id === record.ownerId) return true;

	// Public forms can display their own header/question images to anonymous respondents
	if (record.contextType === "form" && record.contextId) {
		const formRow = await env.DB.prepare(
			`SELECT id FROM ep_forms WHERE id = ?`,
		)
			.bind(record.contextId)
			.first()
			.catch(() => null);
		if (formRow) return true;
	}

	// Chat images: readable by members of the room the image was uploaded
	// to (record.contextId), not by every signed-in user who learns the id.
	// Meet chat images carry a "meet:<code>" context and stay readable by
	// signed-in users, mirroring the chat-attachments store. Legacy rows
	// without a context id keep the old signed-in-only behaviour.
	if (record.contextType === "chat" && user) {
		if (!record.contextId || record.contextId.startsWith("meet:")) return true;
		const room = await env.DB
			.prepare(`SELECT kind FROM ep_chat_rooms WHERE id = ? LIMIT 1`)
			.bind(record.contextId)
			.first<{ kind: string }>()
			.catch(() => null);
		if (!room) return false;
		if (room.kind === "space") return true;
		const member = await env.DB
			.prepare(`SELECT user_id FROM ep_chat_members WHERE room_id = ? AND user_id = ? LIMIT 1`)
			.bind(record.contextId, user.id)
			.first()
			.catch(() => null);
		return Boolean(member);
	}

	// Drive-backed documents (doc / sheet / slide): allow anyone with a
	// Drive role on, or a share-editor session for, the document this
	// media was uploaded into (record.contextId). A caller-supplied
	// ?docId= must never substitute a different document the caller can
	// read — that turned any readable doc into a key for every media id.
	const docIdParam = record.contextId;
	if (docIdParam && (record.contextType === "doc" || record.contextType === "sheet" || record.contextType === "slide" || !record.contextType)) {
		const db = getDb(env);
		if (user) {
			const item = await getDriveItem(db, docIdParam).catch(() => null);
			if (item) {
				const role = await getDriveRole(db, user.id, item).catch(() => null);
				if (role) return true;
			}
		}
		const shareSession = await resolveShareEditorSession(db, request, docIdParam).catch(() => null);
		if (shareSession) return true;
	}

	return false;
}

export async function readWorkspaceMediaBytes(
	env: CloudflareEnv,
	record: WorkspaceMediaRecord,
): Promise<Uint8Array | null> {
	const obj = await env.BUCKET.get(record.r2Key);
	if (!obj) return null;
	const raw = new Uint8Array(await obj.arrayBuffer());
	return decryptDriveBytes(raw, env);
}

export async function copyDriveImageToWorkspaceMedia(
	env: CloudflareEnv,
	input: {
		userId: string;
		driveItemId: string;
		contextType?: WorkspaceMediaContextType | null;
		contextId?: string | null;
		altText?: string | null;
	},
): Promise<WorkspaceMediaRecord> {
	const db = getDb(env);
	const item = await getDriveItem(db, input.driveItemId);
	if (!item || item.kind !== "file" || !item.r2Key) {
		throw new Error("Drive image not found");
	}
	const role = await getDriveRole(db, input.userId, item);
	if (!role) {
		throw new Error("Forbidden");
	}
	const obj = await env.BUCKET.get(item.r2Key);
	if (!obj) {
		throw new Error("Drive image content missing");
	}
	const plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
	return storeWorkspaceMedia(env, {
		ownerId: input.userId,
		bytes: plain,
		mimeType: item.contentType || "image/png",
		sourceKind: "drive",
		sourceUrl: `drive://${item.id}`,
		altText: input.altText ?? item.name,
		contextType: input.contextType ?? null,
		contextId: input.contextId ?? null,
	});
}

export async function listUserMediaAndDriveImages(
	env: CloudflareEnv,
	userId: string,
	query = "",
): Promise<{
	media: Array<{ id: string; url: string; alt: string; mimeType: string; sizeBytes: number; sourceKind: string; createdAt: number }>;
	driveImages: Array<{ id: string; name: string; contentType: string; size: number; updatedAt: number }>;
}> {
	await ensureWorkspaceMediaTable(env.DB);
	const q = query.trim().toLowerCase();

	const mediaRows = await env.DB.prepare(
		`SELECT id, mime_type, size_bytes, source_kind, alt_text, created_at
		 FROM ep_workspace_media
		 WHERE owner_id = ?
		 ORDER BY created_at DESC
		 LIMIT 60`,
	)
		.bind(userId)
		.all<Record<string, unknown>>();

	const media = (mediaRows.results ?? [])
		.map((r) => ({
			id: String(r.id),
			url: `/api/workspace/media/${encodeURIComponent(String(r.id))}`,
			alt: String(r.alt_text ?? ""),
			mimeType: String(r.mime_type),
			sizeBytes: Number(r.size_bytes),
			sourceKind: String(r.source_kind),
			createdAt: Number(r.created_at),
		}))
		.filter((m) => !q || m.alt.toLowerCase().includes(q));

	const db = getDb(env);
	const ownItems = await db
		.select({
			id: driveItems.id,
			name: driveItems.name,
			contentType: driveItems.contentType,
			size: driveItems.size,
			updatedAt: driveItems.updatedAt,
			trashedAt: driveItems.trashedAt,
			kind: driveItems.kind,
		})
		.from(driveItems)
		.where(eq(driveItems.ownerId, userId))
		.limit(300);

	const driveImages = ownItems
		.filter(
			(it) =>
				it.kind === "file" &&
				!it.trashedAt &&
				typeof it.contentType === "string" &&
				it.contentType.startsWith("image/") &&
				(!q || it.name.toLowerCase().includes(q)),
		)
		.sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
		.slice(0, 40)
		.map((it) => ({
			id: it.id,
			name: it.name,
			contentType: it.contentType ?? "image/png",
			size: Number(it.size ?? 0),
			updatedAt: Number(it.updatedAt ?? 0),
		}));

	return { media, driveImages };
}

export { RemoteImageError };
