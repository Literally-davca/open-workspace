import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { MEMORY_APPS, MEMORY_KINDS, MEMORY_MAX_TEXT } from "@/lib/agent/memory/memory-utils";
import {
	editMemory,
	exportMemories,
	forgetAllMemories,
	forgetMemory,
	getMemoryState,
	MemoryUnavailableError,
	rememberMemory,
} from "@/lib/agent/memory/service";
import { backfillMemoryExtraction, noteExtractionConsentChange, runMemoryExtractionForUser } from "@/lib/agent/memory/producers";
import { auditMemory, getMemoryConsents, saveAssistantPreferences, saveMemoryConsents, saveMemoryPolicy } from "@/lib/agent/memory/store";

/*
 * Settings > AI memory API. One route for the whole surface:
 *   GET    state (memories decrypted for the owner, preferences, consents,
 *          admin policy) or ?export=1 for a JSON download
 *   POST   add a memory manually
 *   PATCH  edit / approve a memory
 *   POST   { action: "extract-now" | "backfill", source: "mail" | "document" } — producer run
 *   PUT    { type: "preferences" | "consents" | "policy", value } — policy is admin-only
 *   DELETE ?id=<memory> or ?all=1
 */

const memoryBody = z.object({
	text: z.string().min(3).max(MEMORY_MAX_TEXT),
	kind: z.enum(MEMORY_KINDS).optional(),
	scope: z.enum(["global", "app"]).optional(),
	app: z.enum(MEMORY_APPS).nullable().optional(),
	expiresAt: z.number().int().positive().nullable().optional(),
});

const patchBody = memoryBody.partial().extend({
	id: z.string().min(1),
	status: z.enum(["active", "proposed"]).optional(),
});

function failure(error: unknown) {
	if (error instanceof MemoryUnavailableError) return Response.json({ error: error.message }, { status: 503 });
	return Response.json({ error: "AI memory request failed" }, { status: 500 });
}

export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	try {
		if (new URL(request.url).searchParams.get("export") === "1") {
			const data = await exportMemories(env.DB, user.id, env);
			return new Response(JSON.stringify(data, null, 2), {
				headers: {
					"content-type": "application/json",
					"content-disposition": `attachment; filename="ai-memory-export.json"`,
				},
			});
		}
		return Response.json(await getMemoryState(env.DB, user.id, user.role === "admin", env));
	} catch (error) {
		return failure(error);
	}
}

export async function POST(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const rawBody = (await request.json().catch(() => null)) as { action?: unknown; source?: unknown } | null;
	if (rawBody && (rawBody.action === "extract-now" || rawBody.action === "backfill")) {
		if (rawBody.source !== "mail" && rawBody.source !== "document") {
			return Response.json({ error: "Invalid source" }, { status: 400 });
		}
		try {
			const outcome = rawBody.action === "backfill"
				? await backfillMemoryExtraction(env, user.id, rawBody.source)
				: await runMemoryExtractionForUser(env, user.id, rawBody.source, { manual: true });
			if (outcome.status === "no_consent") {
				return Response.json({ error: "Enable memory and automatic learning for this source first." }, { status: 403 });
			}
			if (outcome.status === "disabled") {
				return Response.json({ error: "AI memory or automatic learning is disabled." }, { status: 403 });
			}
			return Response.json({ extraction: outcome });
		} catch (error) {
			return failure(error);
		}
	}
	const parsed = memoryBody.safeParse(rawBody);
	if (!parsed.success) return Response.json({ error: "Invalid memory" }, { status: 400 });
	try {
		const result = await rememberMemory(env.DB, user.id, { ...parsed.data, source: "manual" }, env);
		if (!result) return Response.json({ error: "Memory limit reached; delete some memories first." }, { status: 409 });
		return Response.json({ memory: result.memory, created: result.created }, { status: result.created ? 201 : 200 });
	} catch (error) {
		return failure(error);
	}
}

export async function PATCH(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = patchBody.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid memory" }, { status: 400 });
	const { id, ...patch } = parsed.data;
	try {
		const memory = await editMemory(env.DB, user.id, id, patch, env);
		if (!memory) return Response.json({ error: "Memory not found" }, { status: 404 });
		return Response.json({ memory });
	} catch (error) {
		return failure(error);
	}
}

export async function PUT(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const body = (await request.json().catch(() => null)) as { type?: unknown; value?: unknown } | null;
	if (!body || typeof body.type !== "string") return Response.json({ error: "Invalid settings" }, { status: 400 });
	try {
		if (body.type === "preferences") {
			const preferences = await saveAssistantPreferences(env.DB, user.id, body.value);
			await auditMemory(env.DB, user.id, "preferences.updated", null);
			return Response.json({ preferences });
		}
		if (body.type === "consents") {
			const before = await getMemoryConsents(env.DB, user.id);
			const consents = await saveMemoryConsents(env.DB, user.id, body.value);
			await noteExtractionConsentChange(env, user.id, before, consents);
			await auditMemory(env.DB, user.id, "consents.updated", null);
			return Response.json({ consents });
		}
		if (body.type === "policy") {
			if (user.role !== "admin") return Response.json({ error: "Admin only" }, { status: 403 });
			const policy = await saveMemoryPolicy(env.DB, user.id, body.value);
			await auditMemory(env.DB, user.id, "policy.updated", null, { enabled: policy.enabled });
			return Response.json({ policy });
		}
		return Response.json({ error: "Invalid settings" }, { status: 400 });
	} catch (error) {
		return failure(error);
	}
}

export async function DELETE(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const params = new URL(request.url).searchParams;
	try {
		if (params.get("all") === "1") {
			const deleted = await forgetAllMemories(env.DB, user.id);
			return Response.json({ deleted });
		}
		const id = params.get("id");
		if (!id) return Response.json({ error: "Missing memory id" }, { status: 400 });
		const deleted = await forgetMemory(env.DB, user.id, id);
		if (!deleted) return Response.json({ error: "Memory not found" }, { status: 404 });
		return Response.json({ deleted: 1 });
	} catch (error) {
		return failure(error);
	}
}
