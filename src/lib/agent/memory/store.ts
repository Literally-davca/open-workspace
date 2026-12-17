/*
 * AI memory persistence. Tables come from migration 0129 (pg/mysql 0053);
 * `ensureMemoryTables` mirrors the DDL with CREATE TABLE IF NOT EXISTS like
 * the other ep_* modules, so an unmigrated database still works. Raw SQL
 * with ? placeholders runs on SQLite, PostgreSQL and MySQL through the
 * D1-shaped DB binding.
 *
 * Memory text only ever lands in `content_enc` (AES-256-GCM, see crypto.ts).
 * The audit table records actions and ids, never memory content.
 */

import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";
import { decryptMemoryText, encryptMemoryText } from "./crypto";
import {
	cleanAssistantPreferences,
	cleanMemoryConsents,
	cleanMemoryPolicy,
	DEFAULT_ASSISTANT_PREFERENCES,
	DEFAULT_MEMORY_CONSENTS,
	DEFAULT_MEMORY_POLICY,
	isMemoryApp,
	isMemoryKind,
	isMemorySource,
	type AiMemory,
	type AssistantPreferences,
	type ConsentFeature,
	type ConsentSource,
	type MemoryConsents,
	type MemoryInput,
	type MemoryPolicy,
} from "./memory-utils";

type Db = CloudflareEnv["DB"];
type EnvLike = CloudflareEnv | Record<string, string | undefined> | undefined;

type MemoryRow = {
	id: string;
	user_id: string;
	content_enc: string;
	kind: string;
	scope: string;
	app: string | null;
	source: string;
	source_ref: string | null;
	sensitivity: string;
	status: string;
	expires_at: number | null;
	created_at: number;
	updated_at: number;
	last_used_at: number | null;
};

const ensuredDbs = new WeakSet<object>();

export async function ensureMemoryTables(db: Db): Promise<void> {
	// DDL is idempotent but not free; run it once per DB binding per process.
	if (ensuredDbs.has(db)) return;
	const text = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_ai_memories (
			id VARCHAR(191) PRIMARY KEY,
			user_id VARCHAR(191) NOT NULL,
			content_enc ${text} NOT NULL,
			kind VARCHAR(32) NOT NULL DEFAULT 'fact',
			scope VARCHAR(16) NOT NULL DEFAULT 'global',
			app VARCHAR(32),
			source VARCHAR(16) NOT NULL DEFAULT 'manual',
			source_ref VARCHAR(191),
			sensitivity VARCHAR(16) NOT NULL DEFAULT 'normal',
			status VARCHAR(16) NOT NULL DEFAULT 'active',
			expires_at BIGINT,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL,
			last_used_at BIGINT
		)`,
		`CREATE TABLE IF NOT EXISTS ep_ai_assistant_preferences (
			user_id VARCHAR(191) PRIMARY KEY,
			assistant_name VARCHAR(64) NOT NULL DEFAULT '',
			tone VARCHAR(32) NOT NULL DEFAULT 'neutral',
			length VARCHAR(16) NOT NULL DEFAULT 'balanced',
			formality INTEGER NOT NULL DEFAULT 50,
			custom_instructions ${text} NOT NULL DEFAULT '',
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS ep_ai_memory_consents (
			user_id VARCHAR(191) NOT NULL,
			feature VARCHAR(32) NOT NULL,
			source VARCHAR(16) NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 0,
			updated_at BIGINT NOT NULL,
			PRIMARY KEY (user_id, feature, source)
		)`,
		`CREATE TABLE IF NOT EXISTS ep_ai_memory_policy (
			id VARCHAR(32) PRIMARY KEY,
			enabled INTEGER NOT NULL DEFAULT 1,
			allow_auto_extract INTEGER NOT NULL DEFAULT 1,
			allow_sensitive INTEGER NOT NULL DEFAULT 1,
			max_memories_per_user INTEGER NOT NULL DEFAULT 500,
			retention_days INTEGER NOT NULL DEFAULT 0,
			updated_by VARCHAR(191),
			updated_at BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS ep_ai_memory_audit (
			id VARCHAR(191) PRIMARY KEY,
			user_id VARCHAR(191) NOT NULL,
			action VARCHAR(48) NOT NULL,
			memory_id VARCHAR(191),
			metadata_json ${text} NOT NULL DEFAULT '{}',
			created_at BIGINT NOT NULL
		)`,
	];
	for (const statement of statements) await db.prepare(statement).run();
	// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error there
	// just means the migration already created it.
	for (const statement of [
		`CREATE INDEX ep_ai_memories_user_idx ON ep_ai_memories (user_id, status, scope, app)`,
		`CREATE INDEX ep_ai_memory_audit_user_idx ON ep_ai_memory_audit (user_id, created_at)`,
	]) {
		try {
			await db.prepare(schemaDialect() === "mysql" ? statement : statement.replace("CREATE INDEX", "CREATE INDEX IF NOT EXISTS")).run();
		} catch {
			// Index already exists.
		}
	}
	ensuredDbs.add(db);
}

function rowToMemory(row: MemoryRow, env?: EnvLike): AiMemory {
	return {
		id: row.id,
		userId: row.user_id,
		text: decryptMemoryText(row.content_enc, row.user_id, env),
		kind: isMemoryKind(row.kind) ? row.kind : "fact",
		scope: row.scope === "app" ? "app" : "global",
		app: isMemoryApp(row.app) ? row.app : null,
		source: isMemorySource(row.source) ? row.source : "manual",
		sourceRef: row.source_ref,
		sensitivity: row.sensitivity === "sensitive" ? "sensitive" : "normal",
		status: row.status === "proposed" ? "proposed" : "active",
		expiresAt: row.expires_at === null ? null : Number(row.expires_at),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
		lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
	};
}

/** Audit without content: action, ids and small counters only. */
export async function auditMemory(
	db: Db,
	userId: string,
	action: string,
	memoryId: string | null,
	metadata: Record<string, string | number | boolean> = {},
): Promise<void> {
	try {
		await ensureMemoryTables(db);
		await db
			.prepare(`INSERT INTO ep_ai_memory_audit (id, user_id, action, memory_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
			.bind(newId("maud"), userId, action, memoryId, JSON.stringify(metadata), Date.now())
			.run();
	} catch {
		// Auditing must not break the memory operation itself.
	}
}

export async function listMemories(db: Db, userId: string, env?: EnvLike): Promise<AiMemory[]> {
	await ensureMemoryTables(db);
	const { results } = await db
		.prepare(`SELECT * FROM ep_ai_memories WHERE user_id = ? ORDER BY status ASC, updated_at DESC LIMIT 1000`)
		.bind(userId)
		.all<MemoryRow>();
	return (results ?? []).map((row) => rowToMemory(row, env));
}

export async function countMemories(db: Db, userId: string): Promise<number> {
	await ensureMemoryTables(db);
	const row = await db.prepare(`SELECT COUNT(*) AS total FROM ep_ai_memories WHERE user_id = ?`).bind(userId).first<{ total: number }>();
	return Number(row?.total ?? 0);
}

export async function insertMemory(db: Db, userId: string, input: MemoryInput & { text: string }, env?: EnvLike): Promise<AiMemory> {
	await ensureMemoryTables(db);
	const now = Date.now();
	const id = newId("mem");
	const scope = input.scope === "app" && input.app ? "app" : "global";
	await db
		.prepare(
			`INSERT INTO ep_ai_memories (id, user_id, content_enc, kind, scope, app, source, source_ref, sensitivity, status, expires_at, created_at, updated_at, last_used_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
		)
		.bind(
			id,
			userId,
			encryptMemoryText(input.text, userId, env),
			input.kind ?? "fact",
			scope,
			scope === "app" ? input.app : null,
			input.source ?? "manual",
			input.sourceRef ?? null,
			input.sensitivity ?? "normal",
			input.status ?? "active",
			input.expiresAt ?? null,
			now,
			now,
		)
		.run();
	const [created] = (await listMemories(db, userId, env)).filter((memory) => memory.id === id);
	return created;
}

export async function updateMemory(
	db: Db,
	userId: string,
	memoryId: string,
	patch: Partial<MemoryInput>,
	env?: EnvLike,
): Promise<AiMemory | null> {
	await ensureMemoryTables(db);
	const existing = (await listMemories(db, userId, env)).find((memory) => memory.id === memoryId);
	if (!existing) return null;
	const scope = (patch.scope ?? existing.scope) === "app" && (patch.app ?? existing.app) ? "app" : "global";
	await db
		.prepare(
			`UPDATE ep_ai_memories SET content_enc = ?, kind = ?, scope = ?, app = ?, sensitivity = ?, status = ?, expires_at = ?, updated_at = ?
			 WHERE id = ? AND user_id = ?`,
		)
		.bind(
			encryptMemoryText(patch.text ?? existing.text, userId, env),
			patch.kind ?? existing.kind,
			scope,
			scope === "app" ? (patch.app ?? existing.app) : null,
			patch.sensitivity ?? existing.sensitivity,
			patch.status ?? existing.status,
			patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
			Date.now(),
			memoryId,
			userId,
		)
		.run();
	return (await listMemories(db, userId, env)).find((memory) => memory.id === memoryId) ?? null;
}

export async function deleteMemory(db: Db, userId: string, memoryId: string): Promise<boolean> {
	await ensureMemoryTables(db);
	const result = await db.prepare(`DELETE FROM ep_ai_memories WHERE id = ? AND user_id = ?`).bind(memoryId, userId).run();
	return Number((result as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}

export async function deleteAllMemories(db: Db, userId: string): Promise<number> {
	await ensureMemoryTables(db);
	const total = await countMemories(db, userId);
	await db.prepare(`DELETE FROM ep_ai_memories WHERE user_id = ?`).bind(userId).run();
	return total;
}

/** Removes expired memories for one user (or everyone when userId is null). */
export async function purgeExpiredMemories(db: Db, userId: string | null, now = Date.now()): Promise<void> {
	await ensureMemoryTables(db);
	if (userId) {
		await db.prepare(`DELETE FROM ep_ai_memories WHERE user_id = ? AND expires_at IS NOT NULL AND expires_at <= ?`).bind(userId, now).run();
	} else {
		await db.prepare(`DELETE FROM ep_ai_memories WHERE expires_at IS NOT NULL AND expires_at <= ?`).bind(now).run();
	}
}

export async function touchMemoriesUsed(db: Db, userId: string, memoryIds: string[]): Promise<void> {
	if (memoryIds.length === 0) return;
	await ensureMemoryTables(db);
	const placeholders = memoryIds.map(() => "?").join(", ");
	await db
		.prepare(`UPDATE ep_ai_memories SET last_used_at = ? WHERE user_id = ? AND id IN (${placeholders})`)
		.bind(Date.now(), userId, ...memoryIds)
		.run();
}

/* Preferences, consents, policy -------------------------------------- */

export async function getAssistantPreferences(db: Db, userId: string): Promise<AssistantPreferences> {
	await ensureMemoryTables(db);
	const row = await db
		.prepare(`SELECT assistant_name, tone, length, formality, custom_instructions FROM ep_ai_assistant_preferences WHERE user_id = ? LIMIT 1`)
		.bind(userId)
		.first<{ assistant_name: string; tone: string; length: string; formality: number; custom_instructions: string }>();
	if (!row) return { ...DEFAULT_ASSISTANT_PREFERENCES };
	return cleanAssistantPreferences({
		assistantName: row.assistant_name,
		tone: row.tone,
		length: row.length,
		formality: Number(row.formality),
		customInstructions: row.custom_instructions,
	});
}

export async function saveAssistantPreferences(db: Db, userId: string, value: unknown): Promise<AssistantPreferences> {
	await ensureMemoryTables(db);
	const preferences = cleanAssistantPreferences(value);
	const existing = await db.prepare(`SELECT user_id FROM ep_ai_assistant_preferences WHERE user_id = ? LIMIT 1`).bind(userId).first();
	if (existing) {
		await db
			.prepare(`UPDATE ep_ai_assistant_preferences SET assistant_name = ?, tone = ?, length = ?, formality = ?, custom_instructions = ?, updated_at = ? WHERE user_id = ?`)
			.bind(preferences.assistantName, preferences.tone, preferences.length, preferences.formality, preferences.customInstructions, Date.now(), userId)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_ai_assistant_preferences (user_id, assistant_name, tone, length, formality, custom_instructions, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
			.bind(userId, preferences.assistantName, preferences.tone, preferences.length, preferences.formality, preferences.customInstructions, Date.now())
			.run();
	}
	return preferences;
}

export async function getMemoryConsents(db: Db, userId: string): Promise<MemoryConsents> {
	await ensureMemoryTables(db);
	const { results } = await db
		.prepare(`SELECT feature, source, enabled FROM ep_ai_memory_consents WHERE user_id = ?`)
		.bind(userId)
		.all<{ feature: string; source: string; enabled: number }>();
	const consents = structuredClone(DEFAULT_MEMORY_CONSENTS);
	for (const row of results ?? []) {
		const feature = row.feature as ConsentFeature;
		const source = row.source as ConsentSource;
		if (consents[feature] && source in consents[feature]) consents[feature][source] = Boolean(Number(row.enabled));
	}
	return consents;
}

export async function saveMemoryConsents(db: Db, userId: string, value: unknown): Promise<MemoryConsents> {
	await ensureMemoryTables(db);
	const consents = cleanMemoryConsents(value);
	const now = Date.now();
	for (const feature of Object.keys(consents) as ConsentFeature[]) {
		for (const source of Object.keys(consents[feature]) as ConsentSource[]) {
			const existing = await db
				.prepare(`SELECT user_id FROM ep_ai_memory_consents WHERE user_id = ? AND feature = ? AND source = ? LIMIT 1`)
				.bind(userId, feature, source)
				.first();
			if (existing) {
				await db
					.prepare(`UPDATE ep_ai_memory_consents SET enabled = ?, updated_at = ? WHERE user_id = ? AND feature = ? AND source = ?`)
					.bind(consents[feature][source] ? 1 : 0, now, userId, feature, source)
					.run();
			} else {
				await db
					.prepare(`INSERT INTO ep_ai_memory_consents (user_id, feature, source, enabled, updated_at) VALUES (?, ?, ?, ?, ?)`)
					.bind(userId, feature, source, consents[feature][source] ? 1 : 0, now)
					.run();
			}
		}
	}
	return consents;
}

export async function getMemoryPolicy(db: Db): Promise<MemoryPolicy> {
	await ensureMemoryTables(db);
	const row = await db
		.prepare(`SELECT enabled, allow_auto_extract, allow_sensitive, max_memories_per_user, retention_days FROM ep_ai_memory_policy WHERE id = 'default' LIMIT 1`)
		.first<{ enabled: number; allow_auto_extract: number; allow_sensitive: number; max_memories_per_user: number; retention_days: number }>();
	if (!row) return { ...DEFAULT_MEMORY_POLICY };
	return cleanMemoryPolicy({
		enabled: Boolean(Number(row.enabled)),
		allowAutoExtract: Boolean(Number(row.allow_auto_extract)),
		allowSensitive: Boolean(Number(row.allow_sensitive)),
		maxMemoriesPerUser: Number(row.max_memories_per_user),
		retentionDays: Number(row.retention_days),
	});
}

export async function saveMemoryPolicy(db: Db, adminUserId: string, value: unknown): Promise<MemoryPolicy> {
	await ensureMemoryTables(db);
	const policy = cleanMemoryPolicy(value);
	const existing = await db.prepare(`SELECT id FROM ep_ai_memory_policy WHERE id = 'default' LIMIT 1`).first();
	const values = [
		policy.enabled ? 1 : 0,
		policy.allowAutoExtract ? 1 : 0,
		policy.allowSensitive ? 1 : 0,
		policy.maxMemoriesPerUser,
		policy.retentionDays,
		adminUserId,
		Date.now(),
	];
	if (existing) {
		await db
			.prepare(`UPDATE ep_ai_memory_policy SET enabled = ?, allow_auto_extract = ?, allow_sensitive = ?, max_memories_per_user = ?, retention_days = ?, updated_by = ?, updated_at = ? WHERE id = 'default'`)
			.bind(...values)
			.run();
	} else {
		await db
			.prepare(`INSERT INTO ep_ai_memory_policy (id, enabled, allow_auto_extract, allow_sensitive, max_memories_per_user, retention_days, updated_by, updated_at) VALUES ('default', ?, ?, ?, ?, ?, ?, ?)`)
			.bind(...values)
			.run();
	}
	return policy;
}
