import { z } from "zod";
import { requireSessionUser } from "@/lib/api/auth";
import { isAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { driveTextStatus, purgeDriveTextIndex, reindexDriveText, saveDriveTextSettings } from "@/lib/drive-search/service";
import { readJsonBody } from "@/lib/http/request";

const noStore = { headers: { "Cache-Control": "no-store" } };

const bodySchema = z.object({
	action: z.enum(["settings", "reindex", "purge"]),
	all: z.boolean().optional(),
	settings: z.object({
		enabled: z.boolean().optional(),
		ocrEnabled: z.boolean().optional(),
		maxFileBytes: z.number().int().min(64 * 1024).max(64 * 1024 * 1024).optional(),
		maxTextChars: z.number().int().min(1000).max(2_000_000).optional(),
		sweepBatch: z.number().int().min(1).max(200).optional(),
	}).optional(),
});

async function authorize(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return { env, error: session.error as Response };
	if (!isAdmin(session.user)) return { env, error: Response.json({ error: "Forbidden" }, { status: 403 }) };
	return { env, error: null };
}

/** Full-text index status: settings, counts, pending/stale files, OCR availability. */
export async function GET(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	return Response.json(await driveTextStatus(env), noStore);
}

/** Save settings, run a reindex batch now, or purge the whole content index. */
export async function POST(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = bodySchema.safeParse(await readJsonBody(request, 8 * 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400, ...noStore });
	if (parsed.data.action === "settings") {
		await saveDriveTextSettings(env.DB, parsed.data.settings ?? {});
		return Response.json(await driveTextStatus(env), noStore);
	}
	if (parsed.data.action === "purge") {
		await purgeDriveTextIndex(env.DB);
		return Response.json(await driveTextStatus(env), noStore);
	}
	const result = await reindexDriveText(env, { all: parsed.data.all });
	return Response.json({ result, ...(await driveTextStatus(env)) }, noStore);
}
