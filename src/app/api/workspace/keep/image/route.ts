import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { decryptDriveBytes, isDriveEncryptionError } from "@/lib/drive/encryption";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

/**
 * Legacy read-only endpoint for note images uploaded before the unified
 * workspace media pipeline (`/api/workspace/media`). New uploads go through
 * the media pipeline and store a media URL in `imageKey`; notes created
 * earlier store a `keep-images/<userId>/...` bucket key served here.
 */
export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}

	const key = new URL(request.url).searchParams.get("key")?.trim() ?? "";
	if (!key.startsWith(`keep-images/${user.id}/`)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const obj = await env.BUCKET.get(key);
	if (!obj) return new Response("Not found", { status: 404 });
	let plain: Uint8Array;
	try {
		plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
	} catch (error) {
		if (isDriveEncryptionError(error)) return NextResponse.json({ error: error.message }, { status: 503 });
		throw error;
	}
	const contentType = obj.httpMetadata?.contentType || "image/png";
	return new Response(Buffer.from(plain), {
		status: 200,
		headers: {
			"Content-Type": contentType,
			"Cache-Control": "private, max-age=3600",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
