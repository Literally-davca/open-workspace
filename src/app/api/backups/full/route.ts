import { NextResponse } from "next/server";
import { createFullBackup } from "@/lib/backups/archive";
import { authorizeBackupAdmin } from "../admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { createAuditLog } from "@/lib/mailboxes/audit";

/** Creates a full-workspace archive (database + blobs + manifest) and downloads it. Optional JSON { password }. */
export async function POST(request: Request) {
	const auth = await authorizeBackupAdmin(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const body = await request.json().catch(() => ({})) as { password?: unknown };
	const password = typeof body.password === "string" && body.password ? body.password : undefined;
	try {
		const { bytes, filename, manifest } = await createFullBackup(auth.env, { password });
		await createAuditLog(auth.env, { action: "backup.full_created", metadata: { actorUserId: auth.user.id, blobs: manifest.blobs.count, missing: manifest.blobs.missing.length, encrypted: Boolean(password) } }).catch(() => undefined);
		return new NextResponse(bytes as BodyInit, {
			headers: {
				"content-type": "application/octet-stream",
				"content-disposition": `attachment; filename="${filename}"`,
				"x-backup-blobs": String(manifest.blobs.count),
				"x-backup-missing-blobs": String(manifest.blobs.missing.length),
			},
		});
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to create full backup" }, { status: 400 });
	}
}
