/*
 * Public REST API for the editors: /api/v1/documents|spreadsheets|presentations
 * (list/get/create/export + comments). Token auth with the owner's API key:
 * `api:read` (default expectation) for reads, separate `api:write` for
 * creates/comments; the MCP equivalents mcp:editors-read/write are accepted
 * too. App passwords, device keys and admin keys never authenticate here.
 * Writes are audit-logged; revocation is deleting the key.
 */

import { NextResponse } from "next/server";
import { allowAgentRequest } from "@/lib/agent/rate-limit";
import { hasPublicApiScope } from "@/lib/api-keys";
import { authenticateApiKey } from "@/lib/api/auth";
import { ADMIN_API_KEY_SCOPES } from "@/lib/api/scopes";
import { getEnv } from "@/lib/cloudflare";
import { driveContentDisposition } from "@/lib/drive/utils";
import { createAuditLog } from "@/lib/mailboxes/audit";
import {
	EditorApiError,
	addEditorComment,
	createEditorFile,
	exportEditorFile,
	getEditorFile,
	listEditorComments,
	listEditorFiles,
	type EditorActor,
	type EditorKind,
} from "./editors";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

async function requireApiActor(request: Request, write: boolean) {
	const env = getEnv();
	const auth = await authenticateApiKey(env, request.headers.get("Authorization"));
	if (!auth || auth.keyKind === "app" || auth.keyKind === "device") {
		return { env, actor: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }) } as const;
	}
	if (auth.scopes.some((scope) => (ADMIN_API_KEY_SCOPES as readonly string[]).includes(scope))) {
		return { env, actor: null, error: NextResponse.json({ error: "Admin keys cannot use the editors API" }, { status: 403 }) } as const;
	}
	if (!hasPublicApiScope(auth.scopes, write)) {
		return {
			env, actor: null,
			error: NextResponse.json(
				{ error: write ? "This key lacks the api:write scope" : "This key lacks the api:read scope" },
				{ status: 403 },
			),
		} as const;
	}
	if (!(await allowAgentRequest(env, `api-v1:${auth.keyId}`))) {
		return { env, actor: null, error: NextResponse.json({ error: "Rate limit exceeded" }, { status: 429 }) } as const;
	}
	const actor: EditorActor = { id: auth.userId, name: auth.user.name ?? "", email: auth.email };
	return { env, actor, keyId: auth.keyId, error: null } as const;
}

function fail(error: unknown) {
	if (error instanceof EditorApiError) return NextResponse.json({ error: error.message }, { status: error.status, ...NO_STORE });
	console.error("api-v1 editors error", error);
	return NextResponse.json({ error: "Internal error" }, { status: 500, ...NO_STORE });
}

async function audit(env: CloudflareEnv, actor: EditorActor, action: string, metadata: Record<string, unknown>) {
	await createAuditLog(env, { actorUserId: actor.id, action, metadata }).catch(() => undefined);
}

export function editorCollectionHandlers(kind: EditorKind, resource: string) {
	return {
		async GET(request: Request) {
			const { env, actor, error } = await requireApiActor(request, false);
			if (error) return error;
			try {
				const params = new URL(request.url).searchParams;
				const items = await listEditorFiles(env, actor, kind, {
					limit: Number(params.get("limit")) || undefined,
					query: params.get("query") ?? undefined,
				});
				return NextResponse.json({ [resource]: items }, NO_STORE);
			} catch (e) { return fail(e); }
		},
		async POST(request: Request) {
			const { env, actor, keyId, error } = await requireApiActor(request, true);
			if (error) return error;
			try {
				const body = (await request.json().catch(() => null)) as { name?: string; content?: string; parentId?: string | null } | null;
				if (!body || (body.name !== undefined && typeof body.name !== "string") || (body.content !== undefined && typeof body.content !== "string")) {
					return NextResponse.json({ error: "Expected JSON { name?, content?, parentId? }" }, { status: 400 });
				}
				const created = await createEditorFile(env, actor, kind, {
					name: body.name, content: body.content, parentId: body.parentId ?? null,
					origin: new URL(request.url).origin,
				});
				await audit(env, actor, `api.${resource}.create`, { keyId, itemId: created.id, name: created.fileName });
				return NextResponse.json({ item: created }, { status: 201, ...NO_STORE });
			} catch (e) { return fail(e); }
		},
	};
}

export function editorItemHandlers(kind: EditorKind) {
	return {
		async GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
			const { env, actor, error } = await requireApiActor(request, false);
			if (error) return error;
			try {
				return NextResponse.json({ item: await getEditorFile(env, actor, kind, (await params).id) }, NO_STORE);
			} catch (e) { return fail(e); }
		},
	};
}

export function editorExportHandlers(kind: EditorKind) {
	return {
		async GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
			const { env, actor, error } = await requireApiActor(request, false);
			if (error) return error;
			try {
				const { bytes, fileName, contentType } = await exportEditorFile(env, actor, kind, (await params).id);
				return new Response(bytes as BodyInit, {
					headers: {
						"Content-Type": contentType,
						"Content-Disposition": driveContentDisposition(fileName, false),
						"Cache-Control": "no-store",
					},
				});
			} catch (e) { return fail(e); }
		},
	};
}

export function editorCommentHandlers(kind: EditorKind, resource: string) {
	return {
		async GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
			const { env, actor, error } = await requireApiActor(request, false);
			if (error) return error;
			try {
				return NextResponse.json(await listEditorComments(env, actor, kind, (await params).id), NO_STORE);
			} catch (e) { return fail(e); }
		},
		async POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
			const { env, actor, keyId, error } = await requireApiActor(request, true);
			if (error) return error;
			try {
				const body = (await request.json().catch(() => null)) as { body?: string; parentId?: string } | null;
				if (!body || typeof body.body !== "string") return NextResponse.json({ error: "Expected JSON { body, parentId? }" }, { status: 400 });
				const id = (await params).id;
				const comment = await addEditorComment(env, actor, kind, id, { body: body.body, parentId: body.parentId });
				await audit(env, actor, `api.${resource}.comment`, { keyId, itemId: id, commentId: comment.id });
				return NextResponse.json({ comment }, { status: 201, ...NO_STORE });
			} catch (e) { return fail(e); }
		},
	};
}
