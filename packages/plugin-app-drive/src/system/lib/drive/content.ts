import { getInlineContentType } from "@mailflare/plugin-sdk/host/lib/http/content-type";
import { driveContentDisposition, driveObjectKey } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { decryptDriveBytes, hasEncryptedDriveMagic, isDriveEncryptionError } from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import type { DriveRow } from "@mailflare/plugin-sdk/host/lib/drive/types";
import { isQuarantined } from "@mailflare/plugin-sdk/host/lib/scanning/store";
import {
	NATIVE_METADATA_MAX_BYTES,
	embedNativeFileMetadata,
	nativeMetadataInstance,
	nativeMetadataKind,
} from "@mailflare/plugin-sdk/host/lib/workspace/files";

/** Parses a single `bytes=` range. Returns null when absent or unusable (multi-range is served whole), "invalid" when unsatisfiable. */
export function parseByteRange(header: string | null, size: number): { start: number; end: number } | "invalid" | null {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
	if (!match || (match[1] === "" && match[2] === "")) return null;
	let start: number;
	let end: number;
	if (match[1] === "") {
		const suffix = Number(match[2]);
		if (suffix === 0) return "invalid";
		start = Math.max(size - suffix, 0);
		end = size - 1;
	} else {
		start = Number(match[1]);
		end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
	}
	return start >= size || start > end ? "invalid" : { start, end };
}

/**
 * Whole-file bytes for server-side inspection (archive preview). Quarantine is the
 * caller's check, same as streamDriveFile; returns null when the object is gone and
 * throws the drive encryption error when the key cannot decrypt it.
 */
export async function loadDriveFileBytes(env: CloudflareEnv, item: DriveRow): Promise<Uint8Array | null> {
	const object = await env.BUCKET.get(item.r2Key ?? driveObjectKey(item.ownerId, item.id));
	if (!object) return null;
	return decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
}

/**
 * Streams a stored file with support for resumable downloads and seeking (`Range` / `If-Range`).
 *
 * A download of a native `.open*` file gets this instance's metadata
 * (instance + file id + editor deep link) embedded on the way out, replacing
 * whatever the stored bytes claim — files saved before metadata embedding,
 * or uploaded and never opened in an editor, still open in the right editor
 * when double-clicked on the desktop. Inline previews are untouched, and
 * callers whose row is not a Drive item (email attachments) opt out with
 * `embedNativeMetadata: false`, since their id is not a Drive file id.
 */
export async function streamDriveFile(
	env: CloudflareEnv,
	request: Request,
	item: DriveRow,
	download: boolean,
	options?: { embedNativeMetadata?: boolean },
): Promise<Response> {
	if (item.kind !== "file") return new Response("Not a file", { status: 400 });
	if (await isQuarantined(env, item.id)) {
		return Response.json({ error: "This file is quarantined by the antivirus scan. An administrator can release it in Admin → Scanning." }, { status: 403 });
	}
	// The uploader chooses the type, so HTML, SVG and anything unparsable download as opaque bytes.
	const inlineType = download ? null : getInlineContentType(item.contentType);
	const embedMetadata = download
		&& options?.embedNativeMetadata !== false
		&& item.size <= NATIVE_METADATA_MAX_BYTES
		&& nativeMetadataKind(item.name, item.contentType ?? "") !== null;
	// The transformed download differs from the stored bytes, so it must not
	// share their ETag (a resume against the stored size would corrupt it).
	const etag = `"${item.id}-${item.updatedAt.getTime().toString(36)}-${item.size.toString(36)}${embedMetadata ? "-owmeta" : ""}"`;
	const headers = new Headers();
	headers.set("Content-Type", inlineType ?? "application/octet-stream");
	headers.set("Content-Disposition", driveContentDisposition(item.name, inlineType !== null));
	headers.set("Accept-Ranges", "bytes");
	headers.set("ETag", etag);
	headers.set("X-Content-Type-Options", "nosniff");
	// Chrome's PDF viewer is blocked by a sandbox or a restrictive default-src (it needs object/plugin loads), and a
	// PDF served with nosniff cannot run script, so it only gets the framing rule.
	headers.set("Content-Security-Policy", inlineType === "application/pdf" ? "frame-ancestors 'self'" : "default-src 'none'; style-src 'unsafe-inline'; sandbox");
	headers.set("Referrer-Policy", "no-referrer");
	headers.set("Cache-Control", "private, no-store");

	if (embedMetadata) {
		// Buffered whole (capped at NATIVE_METADATA_MAX_BYTES above) so the
		// metadata can be rewritten and ranges served from the result.
		const object = await env.BUCKET.get(item.r2Key ?? driveObjectKey(item.ownerId, item.id));
		if (!object) return new Response("File not found", { status: 404 });
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return Response.json({ error: error.message }, { status: 503 });
			throw error;
		}
		const body = embedNativeFileMetadata(item.name, item.contentType ?? "", plain, {
			instance: nativeMetadataInstance(env.APP_URL, request),
			fileId: item.id,
		});
		const ifRange = request.headers.get("If-Range");
		const range = ifRange && ifRange !== etag ? null : parseByteRange(request.headers.get("Range"), body.byteLength);
		if (range === "invalid") {
			headers.set("Content-Range", `bytes */${body.byteLength}`);
			return new Response(null, { status: 416, headers });
		}
		if (range) {
			const slice = body.subarray(range.start, range.end + 1);
			headers.set("Content-Range", `bytes ${range.start}-${range.end}/${body.byteLength}`);
			headers.set("Content-Length", String(slice.byteLength));
			return new Response(request.method === "HEAD" ? null : Buffer.from(slice), { status: 206, headers });
		}
		headers.set("Content-Length", String(body.byteLength));
		return new Response(request.method === "HEAD" ? null : Buffer.from(body), { headers });
	}

	// A client resuming against a file that changed since must start over, which If-Range expresses.
	const ifRange = request.headers.get("If-Range");
	const range = ifRange && ifRange !== etag ? null : parseByteRange(request.headers.get("Range"), item.size);
	if (range === "invalid") {
		headers.set("Content-Range", `bytes */${item.size}`);
		return new Response(null, { status: 416, headers });
	}

	const key = item.r2Key ?? driveObjectKey(item.ownerId, item.id);
	if (!range) {
		const object = await env.BUCKET.get(key);
		if (!object) return new Response("File not found", { status: 404 });
		if (request.method === "HEAD") {
			headers.set("Content-Length", String(item.size));
			return new Response(null, { headers });
		}
		const raw = new Uint8Array(await object.arrayBuffer());
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(raw, env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return Response.json({ error: error.message }, { status: 503 });
			throw error;
		}
		headers.set("Content-Length", String(plain.byteLength));
		return new Response(Buffer.from(plain), { headers });
	}

	// Probe the 6-byte magic header so encrypted files are decrypted before slicing the requested byte range.
	const headProbe = await env.BUCKET.get(key, { range: { offset: 0, length: 6 } });
	if (!headProbe) return new Response("File not found", { status: 404 });
	const headBytes = new Uint8Array(await headProbe.arrayBuffer());
	if (hasEncryptedDriveMagic(headBytes)) {
		const fullObject = await env.BUCKET.get(key);
		if (!fullObject) return new Response("File not found", { status: 404 });
		let plain: Uint8Array;
		try {
			plain = decryptDriveBytes(new Uint8Array(await fullObject.arrayBuffer()), env);
		} catch (error) {
			if (isDriveEncryptionError(error)) return Response.json({ error: error.message }, { status: 503 });
			throw error;
		}
		const plainSize = plain.byteLength;
		const resolvedRange = parseByteRange(request.headers.get("Range"), plainSize);
		if (resolvedRange === "invalid" || !resolvedRange) {
			headers.set("Content-Range", `bytes */${plainSize}`);
			return new Response(null, { status: 416, headers });
		}
		const slice = plain.subarray(resolvedRange.start, resolvedRange.end + 1);
		headers.set("Content-Range", `bytes ${resolvedRange.start}-${resolvedRange.end}/${plainSize}`);
		headers.set("Content-Length", String(slice.byteLength));
		return new Response(request.method === "HEAD" ? null : Buffer.from(slice), { status: 206, headers });
	}

	const object = await env.BUCKET.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } });
	if (!object) return new Response("File not found", { status: 404 });
	headers.set("Content-Range", `bytes ${range.start}-${range.end}/${item.size}`);
	headers.set("Content-Length", String(range.end - range.start + 1));
	return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
}
