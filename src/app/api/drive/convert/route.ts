import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	allowedConvertTargets,
	checkGotenbergHealth,
	convertDocumentWithGotenberg,
	getFileExtension,
	MAX_CONVERT_FILE_BYTES,
	parseConvertTarget,
	type TargetConvertFormat,
} from "@/lib/drive/converter";
import { isFeatureEnabled } from "@/lib/features/ep-features";

export async function GET(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const enabled = await isFeatureEnabled("converter", env);
	if (!enabled) {
		return NextResponse.json({ ok: false, enabled: false, detail: "Converter feature is disabled." });
	}
	const health = await checkGotenbergHealth(env);
	return NextResponse.json({ enabled: true, ...health }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const env = getEnv();
	try {
		await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) {
		return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	}

	if (!(await isFeatureEnabled("converter", env))) {
		return NextResponse.json({ error: "Document conversion is disabled" }, { status: 403 });
	}

	const contentTypeHeader = request.headers.get("content-type")?.toLowerCase() ?? "";
	let filename: string;
	let content: ArrayBuffer;
	let mimeType: string;
	// Target format: query ?target=, x-convert-target header, JSON body or
	// multipart field (in that precedence); defaults to pdf for old callers.
	let target: TargetConvertFormat | null = parseConvertTarget(
		new URL(request.url).searchParams.get("target") ?? request.headers.get("x-convert-target"),
	);
	const targetRequested = new URL(request.url).searchParams.has("target") || request.headers.has("x-convert-target");

	if (contentTypeHeader.includes("application/json")) {
		const body = (await request.json().catch(() => null)) as { html?: unknown; filename?: unknown; target?: unknown } | null;
		if (!target && body?.target !== undefined) {
			target = parseConvertTarget(body.target);
			if (!target) return NextResponse.json({ error: "Unsupported target format" }, { status: 400 });
		}
		if (!body || typeof body.html !== "string" || !body.html.trim()) {
			return NextResponse.json({ error: "Missing 'html' content" }, { status: 400 });
		}
		const bytes = new TextEncoder().encode(body.html);
		if (bytes.byteLength > MAX_CONVERT_FILE_BYTES) {
			return NextResponse.json({ error: "File exceeds 25 MB limit" }, { status: 413 });
		}
		const requested = typeof body.filename === "string" && body.filename.trim() ? body.filename.trim() : "document";
		const base = requested.replace(/\.(pdf|html|htm|opendocs|epdoc)$/i, "") || "document";
		filename = `${base}.html`;
		content = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
		mimeType = "text/html; charset=utf-8";
	} else if (request.headers.get("x-convert-filename")) {
		// Raw body upload (PDF tools): the runtime treats multipart POSTs as server
		// actions with a much smaller limit, so large office files arrive raw.
		filename = decodeURIComponent(request.headers.get("x-convert-filename")!);
		content = await request.arrayBuffer();
		if (content.byteLength > MAX_CONVERT_FILE_BYTES) {
			return NextResponse.json({ error: "File exceeds 25 MB limit" }, { status: 413 });
		}
		mimeType = contentTypeHeader || "application/octet-stream";
	} else {
		const formData = await request.formData().catch(() => null);
		const file = formData?.get("file");
		if (!(file instanceof File)) {
			return NextResponse.json({ error: "Missing multipart 'file' field" }, { status: 400 });
		}
		if (file.size > MAX_CONVERT_FILE_BYTES) {
			return NextResponse.json({ error: "File exceeds 25 MB limit" }, { status: 413 });
		}
		filename = file.name;
		content = await file.arrayBuffer();
		mimeType = file.type;
		const formTarget = formData?.get("target");
		if (!target && typeof formTarget === "string" && formTarget) {
			target = parseConvertTarget(formTarget);
			if (!target) return NextResponse.json({ error: "Unsupported target format" }, { status: 400 });
		}
	}

	if (targetRequested && !target) {
		return NextResponse.json({ error: "Unsupported target format" }, { status: 400 });
	}
	if (target && !allowedConvertTargets(getFileExtension(filename)).includes(target)) {
		return NextResponse.json(
			{ error: `Cannot convert ".${getFileExtension(filename)}" to "${target}"` },
			{ status: 400 },
		);
	}

	try {
		const converted = await convertDocumentWithGotenberg(env, {
			filename,
			content,
			mimeType,
			target: target ?? undefined,
		});
		return new NextResponse(converted.bytes, {
			status: 200,
			headers: {
				"Content-Type": converted.contentType,
				"Content-Disposition": `attachment; filename="${converted.filename}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (error) {
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "Conversion failed" },
			{ status: 422 },
		);
	}
}
