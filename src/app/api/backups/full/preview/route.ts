import { NextResponse } from "next/server";
import { previewFullBackup } from "@/lib/backups/archive";
import { authorizeBackupAdmin } from "../../admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { MAX_UPLOAD_BYTES, resolveUploadedRequest } from "@/lib/uploads/direct";

/** Dry run for a full archive: verifies manifest/checksums and previews the database restore. Writes nothing. */
export async function POST(request: Request) {
	const auth = await authorizeBackupAdmin(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const form = await (await resolveUploadedRequest(auth.env, request, auth.user.id, MAX_UPLOAD_BYTES)).formData();
		const file = form.get("backup");
		if (!(file instanceof File)) return NextResponse.json({ error: "Choose a backup file" }, { status: 400 });
		const password = form.get("password");
		const result = await previewFullBackup(auth.env, new Uint8Array(await file.arrayBuffer()), typeof password === "string" && password ? password : undefined);
		return NextResponse.json(result);
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to read the backup" }, { status: 400 });
	}
}
