/*
 * Per-user BYO AI provider configuration (ep_user_ai_providers).
 * API keys are encrypted at rest with AES-256-GCM derived from the server secret.
 * Honoring the admin's AiProviderPolicy allow-list and fallback rules.
 */

// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ALL_AI_PROVIDER_PRESETS, getAiProviderPolicy, type AiProviderPolicy, type AiProviderPresetId } from "../workspace/preferences.ts";

export type UserAiProviderRecord = {
	userId: string;
	preset: AiProviderPresetId;
	baseUrl: string;
	apiKey: string;
	model: string;
	enabled: boolean;
	updatedAt: number;
};

export type UserAiProviderPublic = Omit<UserAiProviderRecord, "apiKey"> & {
	hasApiKey: boolean;
};

async function deriveAesKey(secret: string): Promise<CryptoKey> {
	const enc = new TextEncoder();
	const hash = await crypto.subtle.digest("SHA-256", enc.encode(`ep-byo-ai:${secret}`));
	return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptApiKey(plaintext: string, secret: string): Promise<string> {
	if (!plaintext) return "";
	const key = await deriveAesKey(secret);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
	const combined = new Uint8Array(iv.length + cipher.byteLength);
	combined.set(iv, 0);
	combined.set(new Uint8Array(cipher), iv.length);
	return `v1:${Buffer.from(combined).toString("base64")}`;
}

export async function decryptApiKey(encoded: string, secret: string): Promise<string> {
	if (!encoded) return "";
	if (!encoded.startsWith("v1:")) return "";
	const raw = Buffer.from(encoded.slice(3), "base64");
	if (raw.length <= 12) return "";
	const iv = raw.subarray(0, 12);
	const ciphertext = raw.subarray(12);
	const key = await deriveAesKey(secret);
	const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
	return new TextDecoder().decode(plain);
}

type ProviderDb = Pick<D1Database, "prepare">;

export async function ensureUserAiProvidersTable(db: ProviderDb): Promise<void> {
	await ensureOnce(db, "ep_user_ai_providers", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_user_ai_providers (
					user_id VARCHAR(191) PRIMARY KEY,
					preset VARCHAR(32) NOT NULL,
					base_url TEXT NOT NULL DEFAULT '',
					api_key_enc TEXT NOT NULL DEFAULT '',
					model VARCHAR(191) NOT NULL DEFAULT '',
					enabled INTEGER NOT NULL DEFAULT 1,
					updated_at BIGINT NOT NULL
				)`,
			)
			.run();
	});
}

export function validateUserProviderInput(
	input: { preset: string; baseUrl?: string; model?: string },
	policy: AiProviderPolicy,
): { preset: AiProviderPresetId; baseUrl: string; model: string } {
	if (!policy.allowUserByoKeys) {
		throw new Error("Personal AI provider keys are disabled by the workspace administrator");
	}
	if (!(ALL_AI_PROVIDER_PRESETS as readonly string[]).includes(input.preset)) {
		throw new Error("Unsupported AI provider preset");
	}
	const preset = input.preset as AiProviderPresetId;
	if (!policy.allowedPresets.includes(preset)) {
		throw new Error(`Provider "${preset}" is not enabled by the workspace administrator`);
	}
	let baseUrl = (input.baseUrl ?? "").trim();
	if (preset === "custom") {
		const url = new URL(baseUrl);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
			throw new Error("Custom provider URL must be an HTTPS base URL without credentials or query parameters");
		}
		baseUrl = url.toString().replace(/\/$/, "");
	} else {
		baseUrl = "";
	}
	const model = (input.model ?? "").trim().slice(0, 191);
	return { preset, baseUrl, model };
}

export async function getUserAiProvider(
	db: ProviderDb | undefined,
	userId: string,
	secret: string,
): Promise<UserAiProviderRecord | null> {
	if (!db || !userId) return null;
	try {
		await ensureUserAiProvidersTable(db);
		const row = await db
			.prepare(`SELECT user_id, preset, base_url, api_key_enc, model, enabled, updated_at FROM ep_user_ai_providers WHERE user_id = ? LIMIT 1`)
			.bind(userId)
			.first<{
				user_id: string;
				preset: string;
				base_url: string;
				api_key_enc: string;
				model: string;
				enabled: number;
				updated_at: number;
			}>();
		if (!row) return null;
		const apiKey = row.api_key_enc ? await decryptApiKey(row.api_key_enc, secret).catch(() => "") : "";
		return {
			userId: row.user_id,
			preset: row.preset as AiProviderPresetId,
			baseUrl: row.base_url || "",
			apiKey,
			model: row.model || "",
			enabled: Boolean(row.enabled),
			updatedAt: Number(row.updated_at),
		};
	} catch {
		return null;
	}
}

export async function saveUserAiProvider(
	db: ProviderDb,
	userId: string,
	secret: string,
	input: { preset: string; baseUrl?: string; apiKey?: string; model?: string; enabled?: boolean },
): Promise<UserAiProviderPublic> {
	const policy = await getAiProviderPolicy(db);
	const clean = validateUserProviderInput(input, policy);
	await ensureUserAiProvidersTable(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT api_key_enc FROM ep_user_ai_providers WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ api_key_enc: string }>();
	const nextKeyEnc = input.apiKey && input.apiKey.trim()
		? await encryptApiKey(input.apiKey.trim(), secret)
		: existing?.api_key_enc ?? "";
	const enabled = input.enabled !== false ? 1 : 0;
	if (existing) {
		await db
			.prepare(`UPDATE ep_user_ai_providers SET preset = ?, base_url = ?, api_key_enc = ?, model = ?, enabled = ?, updated_at = ? WHERE user_id = ?`)
			.bind(clean.preset, clean.baseUrl, nextKeyEnc, clean.model, enabled, now, userId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_user_ai_providers (user_id, preset, base_url, api_key_enc, model, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
			.bind(userId, clean.preset, clean.baseUrl, nextKeyEnc, clean.model, enabled, now)
			.run();
	}
	return {
		userId,
		preset: clean.preset,
		baseUrl: clean.baseUrl,
		model: clean.model,
		enabled: Boolean(enabled),
		hasApiKey: Boolean(nextKeyEnc),
		updatedAt: now,
	};
}

/**
 * Encryption secret for BYO keys, fail-closed like the other credential
 * stores: a dedicated AI_BYO_ENCRYPTION_KEY, else DRIVE_ENCRYPTION_KEY,
 * at least 32 chars. The old hardcoded fallback is gone — keys saved under
 * it were never usable for model calls and must be re-entered.
 */
export function byoEncryptionSecret(env: Record<string, string | undefined>): string | null {
	for (const key of ["AI_BYO_ENCRYPTION_KEY", "DRIVE_ENCRYPTION_KEY"]) {
		const value = env[key]?.trim();
		if (value && value.length >= 32) return value;
	}
	return null;
}

export const BYO_SECRET_HINT =
	"Personal AI keys need AI_BYO_ENCRYPTION_KEY (or DRIVE_ENCRYPTION_KEY) of at least 32 characters in the server environment (openssl rand -hex 32). Keys are never stored under a known default key.";

/** Legacy secrets only for reading keys saved before the fail-closed change. */
export function byoLegacySecrets(env: Record<string, string | undefined>): string[] {
	return [env.AUTH_SECRET, env.SESSION_SECRET].filter((v): v is string => Boolean(v?.trim()));
}

export type ResolvedByoProvider = {
	preset: AiProviderPresetId;
	baseUrl: string;
	apiKey: string;
	model: string;
};

const PRESET_BASE_URLS: Record<string, string> = {
	openai: "https://api.openai.com/v1",
	anthropic: "https://api.anthropic.com/v1",
	openrouter: "https://openrouter.ai/api/v1",
	groq: "https://api.groq.com/openai/v1",
};

/**
 * The user's usable BYO provider for a model call, or null. Honors the
 * admin policy (BYO allowed + preset allow-list) and requires an enabled
 * record with a decryptable key and a model. Cloudflare Workers AI has no
 * per-user key shape here (it needs an account binding), so it never
 * resolves as BYO.
 */
export async function resolveUserByoProvider(
	db: ProviderDb | undefined,
	userId: string,
	env: Record<string, string | undefined>,
): Promise<ResolvedByoProvider | null> {
	if (!db || !userId) return null;
	const policy = await getAiProviderPolicy(db);
	if (!policy.allowUserByoKeys) return null;
	const secret = byoEncryptionSecret(env);
	const secrets = [...(secret ? [secret] : []), ...byoLegacySecrets(env)];
	if (!secrets.length) return null;
	for (const candidate of secrets) {
		const record = await getUserAiProvider(db, userId, candidate);
		if (!record) return null;
		if (!record.enabled || !record.apiKey || !record.model) continue;
		if (!policy.allowedPresets.includes(record.preset)) return null;
		const baseUrl = record.preset === "custom" ? record.baseUrl : PRESET_BASE_URLS[record.preset] ?? "";
		if (!baseUrl) return null;
		return { preset: record.preset, baseUrl, apiKey: record.apiKey, model: record.model };
	}
	return null;
}

export async function deleteUserAiProvider(db: ProviderDb, userId: string): Promise<void> {
	await ensureUserAiProvidersTable(db);
	await db.prepare(`DELETE FROM ep_user_ai_providers WHERE user_id = ?`).bind(userId).run();
}
