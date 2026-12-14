type FlagDb = Pick<D1Database, "prepare">;

export type EpFeatureKey =
	| "aiAssistant"
	| "mcp"
	| "bookingPublic"
	| "drivePublicLinks"
	| "webdav"
	| "docs"
	| "sheets"
	| "converter"
	| "collabora"
	| "caldav"
	| "registrationLocked";

export type FeatureFlagState = {
	key: EpFeatureKey;
	envVar: string;
	enabled: boolean;
	lockedByEnv: boolean;
	defaultEnabled: boolean;
};

const FEATURE_SPECS: Record<EpFeatureKey, { envVar: string; defaultEnabled: boolean }> = {
	aiAssistant: { envVar: "FEATURE_AI_ASSISTANT", defaultEnabled: false },
	mcp: { envVar: "FEATURE_MCP", defaultEnabled: false },
	bookingPublic: { envVar: "FEATURE_BOOKING_PUBLIC", defaultEnabled: false },
	drivePublicLinks: { envVar: "FEATURE_DRIVE_PUBLIC_LINKS", defaultEnabled: true },
	webdav: { envVar: "FEATURE_WEBDAV", defaultEnabled: true },
	docs: { envVar: "FEATURE_DOCS", defaultEnabled: true },
	sheets: { envVar: "FEATURE_SHEETS", defaultEnabled: true },
	converter: { envVar: "FEATURE_CONVERTER", defaultEnabled: true },
	collabora: { envVar: "FEATURE_COLLABORA", defaultEnabled: false },
	caldav: { envVar: "FEATURE_CALDAV", defaultEnabled: true },
	registrationLocked: { envVar: "FEATURE_REGISTRATION_LOCKED", defaultEnabled: false },
};

export const EP_FEATURE_KEYS = Object.keys(FEATURE_SPECS) as EpFeatureKey[];

function parseEnvBool(env: CloudflareEnv | undefined, envVar: string): boolean | null {
	const raw = (env as unknown as Record<string, unknown> | undefined)?.[envVar] ?? process.env[envVar];
	if (typeof raw !== "string" || !raw.trim()) return null;
	const v = raw.trim().toLowerCase();
	if (["1", "true", "yes", "on"].includes(v)) return true;
	if (["0", "false", "no", "off"].includes(v)) return false;
	return null;
}

async function ensureFeatureTable(db: FlagDb): Promise<void> {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS ep_feature_flags (
				feature_key TEXT PRIMARY KEY,
				enabled INTEGER NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
		)
		.run();
}

export async function getFeatureFlags(env?: CloudflareEnv, db?: FlagDb): Promise<FeatureFlagState[]> {
	const dbOverrides = new Map<string, boolean>();
	const targetDb = db ?? (env?.DB as FlagDb | undefined);
	if (targetDb) {
		try {
			await ensureFeatureTable(targetDb);
			const { results } = await targetDb
				.prepare(`SELECT feature_key, enabled FROM ep_feature_flags`)
				.all<{ feature_key: string; enabled: number }>();
			for (const row of results ?? []) {
				dbOverrides.set(row.feature_key, Boolean(row.enabled));
			}
		} catch {
			// Fall back to env/defaults if DB is unavailable.
		}
	}

	return EP_FEATURE_KEYS.map((key) => {
		const spec = FEATURE_SPECS[key];
		const envVal = parseEnvBool(env, spec.envVar);
		if (envVal !== null) {
			return {
				key,
				envVar: spec.envVar,
				enabled: envVal,
				lockedByEnv: true,
				defaultEnabled: spec.defaultEnabled,
			};
		}
		const dbVal = dbOverrides.get(key);
		return {
			key,
			envVar: spec.envVar,
			enabled: dbVal !== undefined ? dbVal : spec.defaultEnabled,
			lockedByEnv: false,
			defaultEnabled: spec.defaultEnabled,
		};
	});
}

export async function isFeatureEnabled(key: EpFeatureKey, env?: CloudflareEnv, db?: FlagDb): Promise<boolean> {
	const spec = FEATURE_SPECS[key];
	const envVal = parseEnvBool(env, spec.envVar);
	if (envVal !== null) return envVal;
	const flags = await getFeatureFlags(env, db);
	return flags.find((f) => f.key === key)?.enabled ?? spec.defaultEnabled;
}

export async function setFeatureFlag(
	db: FlagDb,
	key: EpFeatureKey,
	enabled: boolean,
	env?: CloudflareEnv,
): Promise<FeatureFlagState> {
	const spec = FEATURE_SPECS[key];
	const envVal = parseEnvBool(env, spec.envVar);
	if (envVal !== null) {
		throw new Error(`Feature "${key}" is locked by environment variable ${spec.envVar}`);
	}
	await ensureFeatureTable(db);
	const now = Date.now();
	const existing = await db
		.prepare(`SELECT feature_key FROM ep_feature_flags WHERE feature_key = ? LIMIT 1`)
		.bind(key)
		.first<{ feature_key: string }>();

	if (existing) {
		await db
			.prepare(`UPDATE ep_feature_flags SET enabled = ?, updated_at = ? WHERE feature_key = ?`)
			.bind(enabled ? 1 : 0, now, key)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_feature_flags (feature_key, enabled, updated_at) VALUES (?, ?, ?)`)
			.bind(key, enabled ? 1 : 0, now)
			.run();
	}

	return {
		key,
		envVar: spec.envVar,
		enabled,
		lockedByEnv: false,
		defaultEnabled: spec.defaultEnabled,
	};
}
