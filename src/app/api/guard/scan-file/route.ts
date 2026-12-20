import { NextResponse } from "next/server";
import { readFormDataBody } from "@/lib/http/request";
import type { GuardScanScope } from "@/lib/guard/core";
import { NO_STORE, checkMutationOrigin, requireGuardAdmin } from "@/lib/guard/http";
import { GUARD_MAX_FILE_BYTES } from "@/lib/guard/ocr";
import { scanGuardFile } from "@/lib/guard/service";

const SCOPES = new Set(["mail", "drive", "chat", "forms"]);

/**
 * Signed-in test scan of an uploaded file. Images and scanned PDFs go
 * through the OCR chain (PaddleOCR/RapidOCR profile -> Tesseract -> text
 * layer); without an OCR profile the result says so explicitly
 * (extractionStatus "skipped-no-ocr") instead of pretending a clean pass.
 * Records no incident.
 */
export async function POST(request: Request) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	let form: FormData;
	try {
		form = await readFormDataBody(request, GUARD_MAX_FILE_BYTES + 1024 * 1024);
	} catch {
		return NextResponse.json({ error: "The file is too large (at most 20 MB)" }, { status: 413 });
	}
	const file = form.get("file");
	if (!(file instanceof File) || file.size === 0) {
		return NextResponse.json({ error: "A file is required" }, { status: 400 });
	}
	if (file.size > GUARD_MAX_FILE_BYTES) {
		return NextResponse.json({ error: "The file is too large (at most 20 MB)" }, { status: 413 });
	}
	const scope = (SCOPES.has(String(form.get("scope"))) ? String(form.get("scope")) : "drive") as GuardScanScope;
	const result = await scanGuardFile(auth.env, {
		actor: { id: auth.user!.id, email: auth.user!.email },
		scope,
		bytes: new Uint8Array(await file.arrayBuffer()),
		contentType: file.type || "application/octet-stream",
		name: file.name || "upload",
		record: false,
	});
	return NextResponse.json({ result }, NO_STORE);
}
