import { z } from "zod";
import { requireSessionUser } from "@/lib/api/auth";
import { isAdmin } from "@/lib/auth/admin";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import {
	externalStorageKeyProblem, getExternalStorageSettings, saveExternalStorageSettings,
} from "@/lib/external-storage/service";
import { readJsonBody } from "@/lib/http/request";

const noStore = { headers: { "Cache-Control": "no-store" } };

const settingsSchema = z.object({
	enabled: z.boolean().optional(),
	allowUserMounts: z.boolean().optional(),
	allowPrivateEndpoints: z.boolean().optional(),
	maxUploadBytes: z.number().int().min(1024 * 1024).max(2 * 1024 * 1024 * 1024).optional(),
	maxMountsPerUser: z.number().int().min(1).max(100).optional(),
});

async function authorize(request: Request) {
	const env = getEnv();
	const session = await requireSessionUser(env, request);
	if (session.error) return { env, error: session.error as Response };
	if (!isAdmin(session.user)) return { env, error: Response.json({ error: "Forbidden" }, { status: 403 }) };
	return { env, error: null };
}

/** External-storage admin policy (off by default) + credential-encryption readiness. */
export async function GET(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	return Response.json(
		{ settings: await getExternalStorageSettings(env.DB), encryptionProblem: externalStorageKeyProblem(env) },
		noStore,
	);
}

export async function PUT(request: Request) {
	const { env, error } = await authorize(request);
	if (error) return error;
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const parsed = settingsSchema.safeParse(await readJsonBody(request, 8 * 1024).catch(() => null));
	if (!parsed.success) return Response.json({ error: "Invalid external storage settings" }, { status: 400, ...noStore });
	const settings = await saveExternalStorageSettings(env.DB, parsed.data);
	return Response.json({ settings, encryptionProblem: externalStorageKeyProblem(env) }, noStore);
}
