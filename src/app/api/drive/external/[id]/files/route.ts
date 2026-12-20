import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	downloadMountFile, listMountFiles, mkdirMount, removeMountFile, uploadMountFile,
} from "@/lib/external-storage/service";
import { readJsonBody } from "@/lib/http/request";
import { externalErrorResponse } from "../../route";

const noStore = { headers: { "Cache-Control": "no-store" } };
type Params = { params: Promise<{ id: string }> };

/**
 * Browse a mount (?path=) or download one file (?path=&download=1).
 * Downloads stream through the server so credentials never reach the browser.
 */
export async function GET(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	const url = new URL(request.url);
	const path = url.searchParams.get("path") ?? "";
	try {
		if (url.searchParams.get("download") === "1") {
			const file = await downloadMountFile(env, session.user, (await params).id, path);
			const headers = new Headers({
				"Content-Type": file.contentType,
				"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			});
			if (file.size) headers.set("Content-Length", String(file.size));
			return new Response(file.body, { headers });
		}
		return Response.json(await listMountFiles(env, session.user, (await params).id, path), noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Upload one file (multipart form field "file", ?path= is the target folder). */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const url = new URL(request.url);
		const folder = url.searchParams.get("path") ?? "";
		const form = await request.formData().catch(() => null);
		const file = form?.get("file");
		if (!(file instanceof File)) return Response.json({ error: "Choose a file to upload" }, { status: 400, ...noStore });
		if (file.size > 2 * 1024 * 1024 * 1024) return Response.json({ error: "File is too large" }, { status: 413, ...noStore });
		const target = folder ? `${folder.replace(/\/$/, "")}/${file.name}` : file.name;
		const result = await uploadMountFile(
			env, session.user, (await params).id, target,
			new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream",
		);
		return Response.json(result, { status: 201, ...noStore });
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Create a folder: JSON { path }. */
export async function PUT(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const body = (await readJsonBody(request, 8 * 1024).catch(() => ({}))) as { path?: unknown };
		return Response.json(await mkdirMount(env, session.user, (await params).id, String(body.path ?? "")), { status: 201, ...noStore });
	} catch (error) {
		return externalErrorResponse(error);
	}
}

/** Delete a file or folder: ?path=&kind=file|folder. */
export async function DELETE(request: Request, { params }: Params) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return session.error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	try {
		const url = new URL(request.url);
		await removeMountFile(
			env, session.user, (await params).id,
			url.searchParams.get("path") ?? "",
			url.searchParams.get("kind") === "folder" ? "folder" : "file",
		);
		return Response.json({ ok: true }, noStore);
	} catch (error) {
		return externalErrorResponse(error);
	}
}
