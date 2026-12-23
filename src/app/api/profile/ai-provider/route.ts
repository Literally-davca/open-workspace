import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { getEnv } from "@/lib/cloudflare";
import { readJsonBody } from "@/lib/http/request";
import { getAiProviderPolicy } from "@/lib/workspace/preferences";
import {
	BYO_SECRET_HINT,
	byoEncryptionSecret,
	deleteUserAiProvider,
	getUserAiProvider,
	saveUserAiProvider,
} from "@/lib/agent/user-provider";

function resolveSecret(env: CloudflareEnv): string | null {
	return byoEncryptionSecret(env as unknown as Record<string, string | undefined>);
}

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const secret = resolveSecret(env);
	const [policy, saved] = await Promise.all([
		getAiProviderPolicy(env.DB),
		secret
			? getUserAiProvider(env.DB, auth.user.id, secret)
			: Promise.resolve(null),
	]);
	return NextResponse.json(
		{
			policy,
			encryptionReady: Boolean(secret),
			...(secret ? {} : { encryptionHint: BYO_SECRET_HINT }),
			provider: saved
				? {
					userId: saved.userId,
					preset: saved.preset,
					baseUrl: saved.baseUrl,
					model: saved.model,
					enabled: saved.enabled,
					hasApiKey: Boolean(saved.apiKey),
					updatedAt: saved.updatedAt,
				}
				: null,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

export async function PUT(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	let raw: unknown;
	try {
		raw = await readJsonBody(request, 8 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const body = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
	const secret = resolveSecret(env);
	if (!secret) {
		return NextResponse.json({ error: BYO_SECRET_HINT }, { status: 503 });
	}
	try {
		const provider = await saveUserAiProvider(env.DB, auth.user.id, secret, {
			preset: String(body.preset ?? ""),
			baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
			apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
			model: typeof body.model === "string" ? body.model : undefined,
			enabled: typeof body.enabled === "boolean" ? body.enabled : true,
		});
		return NextResponse.json({ provider }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return NextResponse.json({ error: err instanceof Error ? err.message : "Could not save provider" }, { status: 400 });
	}
}

export async function DELETE(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	await deleteUserAiProvider(env.DB, auth.user.id);
	return NextResponse.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
}
