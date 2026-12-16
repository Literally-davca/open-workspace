import { authorizeDrive } from "../../../../../system/lib/drive/auth";
import { getDriveItem, getDriveRole } from "@mailflare/plugin-sdk/host/lib/drive/access";
import { loadDriveFileBytes } from "../../../../../system/lib/drive/content";
import { driveContentDisposition } from "@mailflare/plugin-sdk/host/lib/drive/utils";
import { isDriveEncryptionError } from "@mailflare/plugin-sdk/host/lib/drive/encryption";
import { isQuarantined } from "@mailflare/plugin-sdk/host/lib/scanning/store";
import { scanBytes } from "@mailflare/plugin-sdk/host/lib/scanning/service";
import { ARCHIVE_PREVIEW_LIMITS, extractArchiveEntry, listArchive } from "@mailflare/plugin-sdk/host/lib/scanning/archive";
import type { ArchivePreviewError } from "@mailflare/plugin-sdk/host/lib/scanning/archive";
import type { DriveItemParams } from "../types";
import { appGate } from "@mailflare/plugin-sdk/host/lib/apps/gate";

/**
 * Archive preview for one Drive file: without parameters, the entry listing (headers
 * only, nothing extracted); with ?entry=<index>, that single entry as a download after
 * an antivirus scan. Same access rule as downloading the file itself, quarantine
 * included. Errors are stable codes the client translates.
 */
const ERROR_STATUS: Record<ArchivePreviewError, number> = {
	unsupported_format: 415,
	unsupported_7z: 415,
	unsupported_rar: 415,
	corrupt: 422,
	too_large: 413,
	entry_not_found: 404,
	entry_too_large: 413,
	entry_encrypted: 422,
	entry_unsupported_method: 422,
	zip_bomb_suspect: 422,
};

function archiveError(error: ArchivePreviewError) {
	return Response.json({ error }, { status: ERROR_STATUS[error], headers: { "Cache-Control": "private, no-store" } });
}

async function getHandler(request: Request, { params }: DriveItemParams) {
	const { id } = await params;
	const auth = await authorizeDrive(request);
	if (auth.error) return auth.error;
	const { env, db, user } = auth;
	const item = await getDriveItem(db, id);
	if (!item || item.kind !== "file" || !(await getDriveRole(db, user.id, item))) return new Response("Not found", { status: 404 });
	if (await isQuarantined(env, item.id)) {
		return Response.json({ error: "quarantined" }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
	}
	if (item.size > ARCHIVE_PREVIEW_LIMITS.maxArchiveBytes) return archiveError("too_large");
	let bytes: Uint8Array | null;
	try {
		bytes = await loadDriveFileBytes(env, item);
	} catch (error) {
		if (isDriveEncryptionError(error)) return Response.json({ error: error.message }, { status: 503 });
		throw error;
	}
	if (!bytes) return new Response("File not found", { status: 404 });

	const entryParam = new URL(request.url).searchParams.get("entry");
	if (entryParam === null) {
		const listing = await listArchive(item.name, bytes);
		if (!listing.ok) return archiveError(listing.error);
		return Response.json(listing, { headers: { "Cache-Control": "private, no-store" } });
	}

	const extracted = await extractArchiveEntry(item.name, bytes, Number(entryParam));
	if (!extracted.ok) return archiveError(extracted.error);
	const baseName = extracted.name.split("/").filter(Boolean).pop() ?? "file";
	// The entry never went through upload scanning on its own (the archive may predate
	// scanning or exceed its limits), so scan before serving; malicious is refused,
	// suspicious is flagged-only per scanning policy and still downloads as opaque bytes.
	const finding = await scanBytes(env, { filename: baseName, bytes: extracted.bytes });
	if (finding.verdict === "malicious") {
		return Response.json({ error: "entry_malicious" }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
	}
	const headers = new Headers();
	headers.set("Content-Type", "application/octet-stream");
	headers.set("Content-Disposition", driveContentDisposition(baseName, false));
	headers.set("Content-Length", String(extracted.bytes.byteLength));
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
	headers.set("Referrer-Policy", "no-referrer");
	headers.set("Cache-Control", "private, no-store");
	return new Response(Buffer.from(extracted.bytes), { headers });
}

export const GET = appGate("app-drive", getHandler);
