import { NextResponse } from "next/server";
import { restoreFullBackup } from "@/lib/backups/archive";
import { restoreRefusal } from "@/lib/backups/restore-service";
import type { RestoreChoices } from "@/lib/backups/preview";
import { authorizeBackupAdmin } from "../../admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { MAX_UPLOAD_BYTES, resolveUploadedRequest } from "@/lib/uploads/direct";
import { createAuditLog } from "@/lib/mailboxes/audit";

/** Restores a full archive after preview. Requires explicit confirm=restore in the form. */
export async function POST(request: Request) {
	const auth = await authorizeBackupAdmin(request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const form = await (await resolveUploadedRequest(auth.env, request, auth.user.id, MAX_UPLOAD_BYTES)).formData();
		const file = form.get("backup");
		if (!(file instanceof File)) return NextResponse.json({ error: "Choose a backup file" }, { status: 400 });
		if (form.get("confirm") !== "restore") return NextResponse.json({ error: "Restore was not confirmed" }, { status: 400 });
		let choices: RestoreChoices = {};
		const rawChoices = form.get("choices");
		if (typeof rawChoices === "string" && rawChoices) {
			try { choices = JSON.parse(rawChoices) as RestoreChoices; } catch { return NextResponse.json({ error: "choices is not valid JSON" }, { status: 400 }); }
		}
		const password = form.get("password");
		const result = await restoreFullBackup(auth.env, new Uint8Array(await file.arrayBuffer()), {
			password: typeof password === "string" && password ? password : undefined,
			choices,
		});
		await createAuditLog(auth.env, { action: "backup.full_restored", metadata: { actorUserId: auth.user.id, safetyBackupKey: result.safetyBackupKey, blobsRestored: result.blobsRestored } }).catch(() => undefined);
		return NextResponse.json({ ok: true, ...result });
	} catch (error) {
		const refusal = restoreRefusal(error);
		if (refusal) return NextResponse.json(refusal.body, { status: refusal.status });
		return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to restore backup" }, { status: 400 });
	}
}
