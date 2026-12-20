// The explicit extension lets the node:test suite load this file directly.
// @ts-expect-error TS5097: allowImportingTsExtensions is off
import { ensureOnce } from "../ensure-once.ts";

/**
 * Organisation units, org groups, temporary admin grants and detailed AI
 * usage — wave 1 Admin. All tables are lazy (CREATE TABLE IF NOT EXISTS on
 * first use, the ep_forms/ep_keep_notes pattern), so no migration is needed
 * and the DDL stays valid on SQLite, Postgres and MySQL alike.
 *
 * A user belongs to at most one OU (ep_user_org primary key) and any number
 * of org groups. Settings resolve global defaults -> OU ancestors (root
 * first) -> the OU itself -> groups -> the user's own overrides. For
 * booleans a group "false" always wins (a restriction group must not be
 * undone by another group); numeric caps take the smallest set value.
 */

export type OrgSettings = {
	/** Per-module override; false hides/blocks the module for members even when globally on. */
	modules?: Record<string, boolean>;
	/** Drive quota cap in bytes; null/absent = inherit. */
	quotaBytes?: number | null;
	/** AI master switch for members. */
	aiEnabled?: boolean;
	/** Monthly AI token cap (input+output); null/absent = inherit. */
	aiMonthlyTokenLimit?: number | null;
	/** Monthly AI spend cap in USD micros; null/absent = inherit. */
	aiMonthlyCostLimitUsdMicros?: number | null;
};

export type EffectiveOrgSettings = {
	modules: Record<string, boolean>;
	quotaBytes: number | null;
	aiEnabled: boolean;
	aiMonthlyTokenLimit: number | null;
	aiMonthlyCostLimitUsdMicros: number | null;
};

export function parseOrgSettings(raw: string | null | undefined): OrgSettings {
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const settings: OrgSettings = {};
		if (parsed.modules && typeof parsed.modules === "object" && !Array.isArray(parsed.modules)) {
			const modules: Record<string, boolean> = {};
			for (const [key, value] of Object.entries(parsed.modules as Record<string, unknown>)) {
				if (/^[a-z0-9_-]{1,40}$/.test(key) && typeof value === "boolean") modules[key] = value;
			}
			if (Object.keys(modules).length > 0) settings.modules = modules;
		}
		const cap = (value: unknown): number | null | undefined =>
			value === null ? null : typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
		const quota = cap(parsed.quotaBytes);
		if (quota !== undefined) settings.quotaBytes = quota;
		if (typeof parsed.aiEnabled === "boolean") settings.aiEnabled = parsed.aiEnabled;
		const tokens = cap(parsed.aiMonthlyTokenLimit);
		if (tokens !== undefined) settings.aiMonthlyTokenLimit = tokens;
		const cost = cap(parsed.aiMonthlyCostLimitUsdMicros);
		if (cost !== undefined) settings.aiMonthlyCostLimitUsdMicros = cost;
		return settings;
	} catch {
		return {};
	}
}

function smallestCap(values: (number | null | undefined)[]): number | null {
	const set = values.filter((v): v is number => typeof v === "number");
	return set.length > 0 ? Math.min(...set) : null;
}

/**
 * Merges settings layers. `ouChain` is root-first (ancestors before the
 * user's own OU); later OU layers override earlier ones. Groups then apply
 * restrictively, and `userOverride` (the user's own quota/limits) wins last
 * for caps it explicitly sets — except a group/OU module or AI switch-off,
 * which a user override can never re-enable.
 */
export function resolveOrgSettings(input: {
	ouChain: OrgSettings[];
	groups: OrgSettings[];
	userOverride?: OrgSettings;
}): EffectiveOrgSettings {
	const modules: Record<string, boolean> = {};
	let aiEnabled = true;
	for (const layer of input.ouChain) {
		for (const [key, value] of Object.entries(layer.modules ?? {})) modules[key] = value;
		if (layer.aiEnabled !== undefined) aiEnabled = layer.aiEnabled;
	}
	for (const layer of input.groups) {
		for (const [key, value] of Object.entries(layer.modules ?? {})) {
			// Restrictive merge: false in any group wins over true elsewhere.
			modules[key] = modules[key] === false || value === false ? false : true;
		}
		if (layer.aiEnabled === false) aiEnabled = false;
	}
	const user = input.userOverride ?? {};
	for (const [key, value] of Object.entries(user.modules ?? {})) {
		if (modules[key] !== false) modules[key] = value;
	}
	if (user.aiEnabled === false) aiEnabled = false;
	const caps = (pick: (s: OrgSettings) => number | null | undefined): number | null => {
		// The user's own explicit cap replaces the inherited one; otherwise
		// the smallest cap along the chain applies.
		if (pick(user) !== undefined) return pick(user) ?? null;
		return smallestCap([...input.ouChain.map(pick), ...input.groups.map(pick)]);
	};
	return {
		modules,
		quotaBytes: caps((s) => s.quotaBytes),
		aiEnabled,
		aiMonthlyTokenLimit: caps((s) => s.aiMonthlyTokenLimit),
		aiMonthlyCostLimitUsdMicros: caps((s) => s.aiMonthlyCostLimitUsdMicros),
	};
}

/* ---------------------------------------------------------- temp admins */

export const TEMP_ADMIN_SCOPES = ["admin", "users", "domains", "mailboxes"] as const;
export type TempAdminScope = (typeof TEMP_ADMIN_SCOPES)[number];

export const TEMP_ADMIN_MAX_MS = 30 * 24 * 60 * 60 * 1000;

export type TempAdminGrant = {
	id: string;
	userId: string;
	grantedBy: string;
	scope: TempAdminScope;
	reason: string;
	startsAt: number;
	expiresAt: number;
	revokedAt: number | null;
	revokedBy: string | null;
	/** users.role/flags before the grant elevated them, restored on removal. */
	priorRole: string;
	priorCanManageUsers: boolean;
	priorCanManageDomains: boolean;
	priorCanManageMailboxes: boolean;
	createdAt: number;
};

export function grantIsActive(grant: Pick<TempAdminGrant, "startsAt" | "expiresAt" | "revokedAt">, now = Date.now()): boolean {
	return grant.revokedAt === null && grant.startsAt <= now && now < grant.expiresAt;
}

/** Validates a requested grant window; returns an error message or null. */
export function validateTempAdminWindow(startsAt: number, expiresAt: number, now = Date.now()): string | null {
	if (!Number.isFinite(startsAt) || !Number.isFinite(expiresAt)) return "Invalid grant window";
	if (expiresAt <= startsAt) return "Expiry must be after the start";
	if (expiresAt <= now) return "Expiry is in the past";
	if (expiresAt - startsAt > TEMP_ADMIN_MAX_MS) return "Temporary admin grants last at most 30 days";
	return null;
}

/** Which users-table flags a scope turns on while the grant is active. */
export function scopeFlags(scope: TempAdminScope): { users: boolean; domains: boolean; mailboxes: boolean } {
	return {
		users: scope === "admin" || scope === "users",
		domains: scope === "admin" || scope === "domains",
		mailboxes: scope === "admin" || scope === "mailboxes",
	};
}

/* ------------------------------------------------------------- AI usage */

export type AiUsageDetailRow = {
	id: string;
	userId: string | null;
	module: string;
	provider: string;
	model: string;
	inputTokens: number | null;
	outputTokens: number | null;
	costUsdMicros: number | null;
	createdAt: number;
};

export type AiUsageAggregate = {
	key: string;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	costUsdMicros: number;
	unpricedRequests: number;
};

/** Groups usage rows by user/module/model. Rows carry no prompt content, ever. */
export function aggregateAiUsage(rows: AiUsageDetailRow[], by: "user" | "module" | "model"): AiUsageAggregate[] {
	const groups = new Map<string, AiUsageAggregate>();
	for (const row of rows) {
		const key = by === "user" ? (row.userId ?? "") : by === "module" ? row.module : row.model;
		let agg = groups.get(key);
		if (!agg) {
			agg = { key, requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsdMicros: 0, unpricedRequests: 0 };
			groups.set(key, agg);
		}
		agg.requests += 1;
		agg.inputTokens += row.inputTokens ?? 0;
		agg.outputTokens += row.outputTokens ?? 0;
		if (row.costUsdMicros === null) agg.unpricedRequests += 1;
		else agg.costUsdMicros += row.costUsdMicros;
	}
	for (const agg of groups.values()) agg.totalTokens = agg.inputTokens + agg.outputTokens;
	return [...groups.values()].sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);
}

function csvCell(value: string): string {
	const safe = /^[=+\-@\t\r]/.test(value) || /^\s+[=+\-@]/.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function aiUsageToCsv(rows: AiUsageDetailRow[], userLabel: (userId: string | null) => string): string {
	const header = ["created_at", "user", "module", "provider", "model", "input_tokens", "output_tokens", "total_tokens", "estimated_cost_usd"];
	const lines = rows.map((row) =>
		[
			new Date(row.createdAt).toISOString(),
			userLabel(row.userId),
			row.module,
			row.provider,
			row.model,
			String(row.inputTokens ?? ""),
			String(row.outputTokens ?? ""),
			String((row.inputTokens ?? 0) + (row.outputTokens ?? 0)),
			row.costUsdMicros === null ? "" : (row.costUsdMicros / 1_000_000).toFixed(6),
		]
			.map(csvCell)
			.join(","),
	);
	return [header.join(","), ...lines].join("\r\n");
}

/** Whether a user's month-to-date usage already meets a cap (null cap = no limit). */
export function aiLimitExceeded(
	usage: { totalTokens: number; costUsdMicros: number },
	limits: { aiMonthlyTokenLimit: number | null; aiMonthlyCostLimitUsdMicros: number | null },
): boolean {
	if (limits.aiMonthlyTokenLimit !== null && usage.totalTokens >= limits.aiMonthlyTokenLimit) return true;
	if (limits.aiMonthlyCostLimitUsdMicros !== null && usage.costUsdMicros >= limits.aiMonthlyCostLimitUsdMicros) return true;
	return false;
}

/* ------------------------------------------------------------------ DDL */

type OrgDb = Pick<D1Database, "prepare">;

export async function ensureOrgTables(db: OrgDb): Promise<void> {
	await ensureOnce(db, "ep_org_tables", async () => {
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_org_units (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				parent_id TEXT,
				settings_json TEXT NOT NULL DEFAULT '{}',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_org_groups (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				settings_json TEXT NOT NULL DEFAULT '{}',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			// One OU per user: the primary key is the enforcement.
			`CREATE TABLE IF NOT EXISTS ep_user_org (
				user_id TEXT PRIMARY KEY,
				ou_id TEXT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_org_group_members (
				group_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				added_at BIGINT NOT NULL,
				PRIMARY KEY (group_id, user_id)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_temp_admin_grants (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				granted_by TEXT NOT NULL,
				scope TEXT NOT NULL,
				reason TEXT NOT NULL DEFAULT '',
				starts_at BIGINT NOT NULL,
				expires_at BIGINT NOT NULL,
				revoked_at BIGINT,
				revoked_by TEXT,
				prior_role TEXT NOT NULL DEFAULT 'user',
				prior_can_manage_users INTEGER NOT NULL DEFAULT 0,
				prior_can_manage_domains INTEGER NOT NULL DEFAULT 0,
				prior_can_manage_mailboxes INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL
			)`,
			// Detailed usage next to the legacy ai_usage table: who, which
			// module, which model, tokens and estimated cost. No prompt or
			// response content is ever stored here.
			`CREATE TABLE IF NOT EXISTS ep_ai_usage_detail (
				id TEXT PRIMARY KEY,
				user_id TEXT,
				module TEXT NOT NULL,
				provider TEXT NOT NULL,
				model TEXT NOT NULL,
				input_tokens BIGINT,
				output_tokens BIGINT,
				cost_usd_micros BIGINT,
				created_at BIGINT NOT NULL
			)`,
			// Per-user AI caps set directly by an admin (OU/group caps live in
			// their settings_json; this row is the user override layer).
			`CREATE TABLE IF NOT EXISTS ep_user_ai_limits (
				user_id TEXT PRIMARY KEY,
				monthly_token_limit BIGINT,
				monthly_cost_limit_usd_micros BIGINT,
				updated_at BIGINT NOT NULL
			)`,
		];
		for (const ddl of statements) await db.prepare(ddl).run();
		for (const ddl of [
			`CREATE INDEX ep_org_units_parent_idx ON ep_org_units (parent_id)`,
			`CREATE INDEX ep_user_org_ou_idx ON ep_user_org (ou_id)`,
			`CREATE INDEX ep_org_group_members_user_idx ON ep_org_group_members (user_id)`,
			`CREATE INDEX ep_temp_admin_user_idx ON ep_temp_admin_grants (user_id, expires_at)`,
			`CREATE INDEX ep_ai_usage_detail_created_idx ON ep_ai_usage_detail (created_at)`,
			`CREATE INDEX ep_ai_usage_detail_user_idx ON ep_ai_usage_detail (user_id, created_at)`,
		]) {
			await db.prepare(ddl).run().catch(() => undefined);
		}
	});
}

/** The user's OU settings chain (root first) plus their group settings. */
export async function loadUserOrgLayers(
	db: OrgDb,
	userId: string,
): Promise<{ ouId: string | null; ouChain: OrgSettings[]; groups: OrgSettings[] }> {
	await ensureOrgTables(db);
	const membership = await db
		.prepare(`SELECT ou_id FROM ep_user_org WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ ou_id: string }>()
		.catch(() => null);
	const ouChain: OrgSettings[] = [];
	let ouId: string | null = membership?.ou_id ?? null;
	// Walk up at most 20 levels; a cycle in parent_id stops instead of looping.
	const seen = new Set<string>();
	let cursor = ouId;
	const leafFirst: OrgSettings[] = [];
	while (cursor && !seen.has(cursor) && seen.size < 20) {
		seen.add(cursor);
		const row = await db
			.prepare(`SELECT parent_id, settings_json FROM ep_org_units WHERE id = ? LIMIT 1`)
			.bind(cursor)
			.first<{ parent_id: string | null; settings_json: string }>()
			.catch(() => null);
		if (!row) break;
		leafFirst.push(parseOrgSettings(row.settings_json));
		cursor = row.parent_id;
	}
	ouChain.push(...leafFirst.reverse());
	const { results } = await db
		.prepare(
			`SELECT g.settings_json FROM ep_org_groups g
			 INNER JOIN ep_org_group_members m ON m.group_id = g.id
			 WHERE m.user_id = ?`,
		)
		.bind(userId)
		.all<{ settings_json: string }>()
		.catch(() => ({ results: [] as { settings_json: string }[] }));
	return { ouId, ouChain, groups: (results ?? []).map((r) => parseOrgSettings(r.settings_json)) };
}

/** Effective settings for one user, including their own quota/AI-limit overrides. */
export async function effectiveSettingsForUser(db: OrgDb, userId: string): Promise<EffectiveOrgSettings> {
	const layers = await loadUserOrgLayers(db, userId);
	const userOverride: OrgSettings = {};
	const quota = await db
		.prepare(`SELECT quota_bytes FROM ep_user_quotas WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ quota_bytes: number | null }>()
		.catch(() => null);
	if (quota) userOverride.quotaBytes = quota.quota_bytes === null ? null : Number(quota.quota_bytes);
	const aiLimits = await db
		.prepare(`SELECT monthly_token_limit, monthly_cost_limit_usd_micros FROM ep_user_ai_limits WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ monthly_token_limit: number | null; monthly_cost_limit_usd_micros: number | null }>()
		.catch(() => null);
	if (aiLimits) {
		userOverride.aiMonthlyTokenLimit =
			aiLimits.monthly_token_limit === null ? null : Number(aiLimits.monthly_token_limit);
		userOverride.aiMonthlyCostLimitUsdMicros =
			aiLimits.monthly_cost_limit_usd_micros === null ? null : Number(aiLimits.monthly_cost_limit_usd_micros);
	}
	return resolveOrgSettings({ ...layers, userOverride });
}

/** False only when an OU/group explicitly switches the module off for this user. */
export async function orgAllowsModule(db: OrgDb, userId: string, moduleId: string): Promise<boolean> {
	try {
		const settings = await effectiveSettingsForUser(db, userId);
		return settings.modules[moduleId] !== false;
	} catch {
		return true;
	}
}

/** Records one detailed AI call. Never throws; usage bookkeeping must not break the feature. */
export async function recordAiUsageDetail(
	db: OrgDb,
	row: Omit<AiUsageDetailRow, "id" | "createdAt"> & { id: string },
): Promise<void> {
	try {
		await ensureOrgTables(db);
		await db
			.prepare(
				`INSERT INTO ep_ai_usage_detail (id, user_id, module, provider, model, input_tokens, output_tokens, cost_usd_micros, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(row.id, row.userId, row.module, row.provider, row.model, row.inputTokens, row.outputTokens, row.costUsdMicros, Date.now())
			.run();
	} catch (error) {
		console.warn("Could not record detailed AI usage", error);
	}
}

/** Month-to-date (UTC calendar month) detailed usage for one user. */
export async function userAiUsageThisMonth(
	db: OrgDb,
	userId: string,
	now = Date.now(),
): Promise<{ requests: number; totalTokens: number; costUsdMicros: number }> {
	await ensureOrgTables(db);
	const start = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS requests,
			        COALESCE(SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) AS tokens,
			        COALESCE(SUM(COALESCE(cost_usd_micros, 0)), 0) AS cost
			 FROM ep_ai_usage_detail WHERE user_id = ? AND created_at >= ?`,
		)
		.bind(userId, start)
		.first<{ requests: number; tokens: number; cost: number }>();
	return {
		requests: Number(row?.requests ?? 0),
		totalTokens: Number(row?.tokens ?? 0),
		costUsdMicros: Number(row?.cost ?? 0),
	};
}
