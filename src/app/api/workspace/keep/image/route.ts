import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import {
	decryptDriveBytes,
	encryptDriveBytes,
	getDriveEncryptionPolicy,
	shouldEncryptDriveForUser,
} from "@/lib/drive/encryption";
import { newId } from "@/lib/ids";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export async function POST(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) {
		return NextResponse.json({ error: "Keep module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const formData = await request.formData().catch(() => null);
	const file = formData?.get("file");
	if (!(file instanceof File)) {
		return NextResponse.json({ error: "Missing image file" }, { status: 400 });
	}
	if (!ALLOWED_TYPES.has(file.type)) {
		return NextResponse.json({ error: "Unsupported image type" }, { status: 400 });
	}
	if (file.size > MAX_IMAGE_BYTES) {
		return NextResponse.json({ error: "Image exceeds 5 MB limit" }, { status: 413 });
	}

	const key = `keep-images/${user.id}/${newId("kimg")}`;
	const raw = new Uint8Array(await file.arrayBuffer());
	const policy = await getDriveEncryptionPolicy(env.DB);
	const stored = shouldEncryptDriveForUser(policy, user.id) ? encryptDriveBytes(raw, env) : raw;
	await env.BUCKET.put(key, stored, { httpMetadata: { contentType: file.type } });

	return NextResponse.json({ imageKey: key }, { status: 201 });
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const key = new URL(request.url).searchParams.get("key")?.trim() ?? "";
	if (!key.startsWith(`keep-images/${user.id}/`)) {
		return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	}

	const obj = await env.BUCKET.get(key);
	if (!obj) return new Response("Not found", { status: 404 });
	const plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), env);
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
