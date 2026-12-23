import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { backups } from "@/db/schema";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { ExternalStorageError } from "@/lib/external-storage/core";
import { uploadMountFile } from "@/lib/external-storage/service";
import { readJsonBody } from "@/lib/http/request";
import { authorizeBackupAdmin } from "../../admin";

/**
 * Copy a finished backup to an S3/WebDAV external-storage mount (the
 * Admin -> Backups home of the old OpenMarket "backups-s3-webdav" idea).
 * Primary admin only; the mount must be one the admin can use and writable,
 * and the external-upload size limit applies. The backup itself stays in
 * the instance bucket — this is an off-site copy, not a move.
 */
export async function POST(
	request: Request,
	{ params }: { params: Promise<{ id: string }> },
) {
	const auth = await authorizeBackupAdmin(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}
	const { env, user } = auth;
	try {
		const body = (await readJsonBody(request, 16 * 1024).catch(() => null)) as
			| { mountId?: unknown; folder?: unknown }
			| null;
		const mountId = typeof body?.mountId === "string" ? body.mountId : "";
		if (!mountId) return NextResponse.json({ error: "Choose an external storage" }, { status: 400 });
		const folder = typeof body?.folder === "string" ? body.folder.trim().replace(/^\/+|\/+$/g, "") : "";
		const { id } = await params;
		const [backup] = await getDb(env).select().from(backups).where(eq(backups.id, id)).limit(1);
		if (!backup?.r2Key || backup.status !== "completed") {
			return NextResponse.json({ error: "Backup file not found" }, { status: 404 });
		}
		const object = await env.BUCKET.get(backup.r2Key);
		if (!object) return NextResponse.json({ error: "Backup file not found" }, { status: 404 });
		const filename = backup.filename ?? `${backup.id}.sql`;
		const path = folder ? `${folder}/${filename}` : filename;
		const result = await uploadMountFile(
			env,
			user,
			mountId,
			path,
			new Uint8Array(await object.arrayBuffer()),
			"application/sql",
		);
		return NextResponse.json({ ok: true, path: result.path, size: result.size });
	} catch (error) {
		if (error instanceof ExternalStorageError) {
			return NextResponse.json({ error: error.message }, { status: error.status });
		}
		console.error("Backup external copy failed", error);
		return NextResponse.json({ error: "Could not copy the backup to external storage" }, { status: 502 });
	}
}
