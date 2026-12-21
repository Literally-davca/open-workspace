/*
 * Shared workspace & per-user preferences (ep_workspace_preferences).
 * Used for:
 *   - hide_templates (per-user boolean + instance default)
 *   - ai_provider_policy (instance allow-list & BYO settings)
 */

// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

export const INSTANCE_SCOPE = "instance";
export const PREF_HIDE_TEMPLATES = "hide_templates";
export const PREF_AI_PROVIDER_POLICY = "ai_provider_policy";

export const ALL_AI_PROVIDER_PRESETS = ["openai", "anthropic", "openrouter", "groq", "cloudflare", "custom"] as const;
export type AiProviderPresetId = (typeof ALL_AI_PROVIDER_PRESETS)[number];

export type AiProviderPolicy = {
	allowedPresets: AiProviderPresetId[];
	allowUserByoKeys: boolean;
	allowFallbackToInstance: boolean;
};

export const DEFAULT_AI_PROVIDER_POLICY: AiProviderPolicy = {
	allowedPresets: ["openai", "anthropic", "openrouter", "groq", "cloudflare", "custom"],
	allowUserByoKeys: false,
	allowFallbackToInstance: true,
};

type PrefDb = Pick<D1Database, "prepare">;

export async function ensureWorkspacePreferencesTable(db: PrefDb): Promise<void> {
	await ensureOnce(db, "ep_workspace_preferences", async () => {
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_workspace_preferences (
					scope VARCHAR(191) NOT NULL,
					pref_key VARCHAR(128) NOT NULL,
					value_json TEXT NOT NULL,
					updated_at BIGINT NOT NULL,
					PRIMARY KEY (scope, pref_key)
				)`,
			)
			.run();
	});
}

export async function getPreference<T>(
	db: PrefDb | undefined,
	scope: string,
	key: string,
): Promise<T | null> {
	if (!db) return null;
	try {
		await ensureWorkspacePreferencesTable(db);
		const row = await db
			.prepare(`SELECT value_json FROM ep_workspace_preferences WHERE scope = ? AND pref_key = ? LIMIT 1`)
			.bind(scope, key)
			.first<{ value_json: string }>();
		if (!row?.value_json) return null;
		return JSON.parse(row.value_json) as T;
	} catch {
		return null;
	}
}

export async function setPreference(
	db: PrefDb,
	scope: string,
	key: string,
	value: unknown,
): Promise<void> {
	await ensureWorkspacePreferencesTable(db);
	const now = Date.now();
	const json = JSON.stringify(value);
	const existing = await db
		.prepare(`SELECT scope FROM ep_workspace_preferences WHERE scope = ? AND pref_key = ? LIMIT 1`)
		.bind(scope, key)
		.first<{ scope: string }>();
	if (existing) {
		await db
			.prepare(`UPDATE ep_workspace_preferences SET value_json = ?, updated_at = ? WHERE scope = ? AND pref_key = ?`)
			.bind(json, now, scope, key)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_workspace_preferences (scope, pref_key, value_json, updated_at) VALUES (?, ?, ?, ?)`)
			.bind(scope, key, json, now)
			.run();
	}
}

export async function deletePreference(db: PrefDb, scope: string, key: string): Promise<void> {
	await ensureWorkspacePreferencesTable(db);
	await db
		.prepare(`DELETE FROM ep_workspace_preferences WHERE scope = ? AND pref_key = ?`)
		.bind(scope, key)
		.run();
}

export async function getHideTemplatesState(
	db: PrefDb | undefined,
	userId?: string | null,
): Promise<{ hidden: boolean; userOverride: boolean | null; instanceDefault: boolean }> {
	const instanceRaw = await getPreference<boolean>(db, INSTANCE_SCOPE, PREF_HIDE_TEMPLATES);
	const instanceDefault = instanceRaw === true;
	const userRaw = userId ? await getPreference<boolean>(db, userId, PREF_HIDE_TEMPLATES) : null;
	const userOverride = typeof userRaw === "boolean" ? userRaw : null;
	return {
		hidden: userOverride !== null ? userOverride : instanceDefault,
		userOverride,
		instanceDefault,
	};
}

export function sanitizeAiProviderPolicy(raw: unknown): AiProviderPolicy {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ...DEFAULT_AI_PROVIDER_POLICY, allowedPresets: [...DEFAULT_AI_PROVIDER_POLICY.allowedPresets] };
	}
	const obj = raw as Record<string, unknown>;
	const allowed = Array.isArray(obj.allowedPresets)
		? obj.allowedPresets.filter((p): p is AiProviderPresetId =>
			typeof p === "string" && (ALL_AI_PROVIDER_PRESETS as readonly string[]).includes(p),
		)
		: [...DEFAULT_AI_PROVIDER_POLICY.allowedPresets];
	return {
		allowedPresets: [...new Set(allowed)],
		allowUserByoKeys: Boolean(obj.allowUserByoKeys),
		allowFallbackToInstance: obj.allowFallbackToInstance !== false,
	};
}

export async function getAiProviderPolicy(db: PrefDb | undefined): Promise<AiProviderPolicy> {
	const raw = await getPreference<unknown>(db, INSTANCE_SCOPE, PREF_AI_PROVIDER_POLICY);
	return sanitizeAiProviderPolicy(raw);
}
