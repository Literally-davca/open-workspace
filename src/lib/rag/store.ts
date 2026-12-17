/*
 * Document context chat (RAG) persistence. Tables are created by migration
 * (0130 / pg+mysql 0054); `ensureRagTables` mirrors the DDL with
 * CREATE TABLE IF NOT EXISTS like the other ep_* modules, so a database that
 * has not migrated yet still works. Raw SQL with ? placeholders runs on
 * SQLite, PostgreSQL and MySQL through the D1-shaped DB binding.
 *
 * The index is per user: a file shared with two people who both opt in gets a
 * copy of its chunks under each of them. That is what makes the per-query ACL
 * check (service.ts) sufficient — unsharing, trashing or deleting a file
 * drops its chunks from that user's results without touching anyone else's.
 */

import { schemaDialect } from "@/db/dialect";
import { newId } from "@/lib/ids";
import { normalizeRagPolicy, type RagPolicy, type SparseVector } from "./core";

type Db = CloudflareEnv["DB"];

export type RagSourceRow = {
	id: string;
	user_id: string;
	item_id: string;
	kind: string;
	name: string;
	status: string;
	file_count: number;
	chunk_count: number;
	error: string | null;
	last_indexed_at: number | null;
	created_at: number;
	updated_at: number;
};

export type RagDocumentRow = {
	user_id: string;
	item_id: string;
	source_id: string;
	owner_id: string;
	name: string;
	version_key: string;
	size: number;
	status: string;
	chunk_count: number;
	error: string | null;
	indexed_at: number | null;
};

export type RagChunkRow = {
	id: string;
	user_id: string;
	item_id: string;
	chunk_index: number;
	section: string;
	text: string;
	token_count: number;
	embedding_json: string | null;
	version_key: string;
};

export async function ensureRagTables(db: Db): Promise<void> {
	const text = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
	const statements = [
		`CREATE TABLE IF NOT EXISTS ep_rag_settings (
			id VARCHAR(32) PRIMARY KEY,
			enabled INTEGER NOT NULL DEFAULT 1,
			allow_shared_files INTEGER NOT NULL DEFAULT 1,
			require_consent INTEGER NOT NULL DEFAULT 1,
			embedding_mode VARCHAR(16) NOT NULL DEFAULT 'local',
			max_files_per_user INTEGER NOT NULL DEFAULT 200,
			max_total_bytes BIGINT NOT NULL DEFAULT 52428800,
			max_chunks_per_query INTEGER NOT NULL DEFAULT 8,
			max_prompt_tokens INTEGER NOT NULL DEFAULT 3500,
			updated_at BIGINT NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS ep_rag_consents (
			user_id VARCHAR(191) PRIMARY KEY,
			consented_at BIGINT NOT NULL,
			version INTEGER NOT NULL DEFAULT 1
		)`,
		`CREATE TABLE IF NOT EXISTS ep_rag_sources (
			id VARCHAR(191) PRIMARY KEY,
			user_id VARCHAR(191) NOT NULL,
			item_id VARCHAR(191) NOT NULL,
			kind VARCHAR(16) NOT NULL,
			name TEXT NOT NULL DEFAULT '',
			status VARCHAR(16) NOT NULL DEFAULT 'pending',
			file_count INTEGER NOT NULL DEFAULT 0,
			chunk_count INTEGER NOT NULL DEFAULT 0,
			error TEXT,
			last_indexed_at BIGINT,
			created_at BIGINT NOT NULL,
			updated_at BIGINT NOT NULL,
			UNIQUE (user_id, item_id)
		)`,
		`CREATE TABLE IF NOT EXISTS ep_rag_documents (
			user_id VARCHAR(191) NOT NULL,
			item_id VARCHAR(191) NOT NULL,
			source_id VARCHAR(191) NOT NULL DEFAULT '',
			owner_id VARCHAR(191) NOT NULL DEFAULT '',
			name TEXT NOT NULL DEFAULT '',
			version_key VARCHAR(191) NOT NULL DEFAULT '',
			size BIGINT NOT NULL DEFAULT 0,
			status VARCHAR(16) NOT NULL DEFAULT 'pending',
			chunk_count INTEGER NOT NULL DEFAULT 0,
			error TEXT,
			indexed_at BIGINT,
			PRIMARY KEY (user_id, item_id)
		)`,
		`CREATE TABLE IF NOT EXISTS ep_rag_chunks (
			id VARCHAR(191) PRIMARY KEY,
			user_id VARCHAR(191) NOT NULL,
			item_id VARCHAR(191) NOT NULL,
			chunk_index INTEGER NOT NULL DEFAULT 0,
			section TEXT NOT NULL DEFAULT '',
			text ${text} NOT NULL,
			text_norm ${text} NOT NULL,
			token_count INTEGER NOT NULL DEFAULT 0,
			embedding_json ${text},
			version_key VARCHAR(191) NOT NULL DEFAULT '',
			created_at BIGINT NOT NULL DEFAULT 0
		)`,
	];
	for (const statement of statements) await db.prepare(statement).run();
	for (const statement of [
		`CREATE INDEX IF NOT EXISTS ep_rag_sources_user_idx ON ep_rag_sources (user_id, updated_at)`,
		`CREATE INDEX IF NOT EXISTS ep_rag_documents_user_idx ON ep_rag_documents (user_id, status)`,
		`CREATE INDEX IF NOT EXISTS ep_rag_chunks_user_item_idx ON ep_rag_chunks (user_id, item_id, chunk_index)`,
		`CREATE INDEX IF NOT EXISTS ep_rag_chunks_item_idx ON ep_rag_chunks (item_id)`,
	]) {
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error there is fine.
		await db.prepare(statement).run().catch(() => undefined);
	}
}

/** INSERT-or-update that spells the conflict clause per dialect. */
async function upsert(db: Db, table: string, columns: string[], values: unknown[], conflictColumns: string[]): Promise<void> {
	const placeholders = columns.map(() => "?").join(", ");
	const updates = columns.filter((column) => !conflictColumns.includes(column));
	const clause = schemaDialect() === "mysql"
		? `ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column} = VALUES(${column})`).join(", ")}`
		: `ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${updates.map((column) => `${column} = excluded.${column}`).join(", ")}`;
	await db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ${clause}`).bind(...values).run();
}

/* ------------------------------------------------------------------- policy */

export async function getRagPolicy(db: Db): Promise<RagPolicy> {
	await ensureRagTables(db);
	const row = await db.prepare(`SELECT * FROM ep_rag_settings WHERE id = 'default' LIMIT 1`).first<Record<string, unknown>>();
	if (!row) return normalizeRagPolicy(null);
	return normalizeRagPolicy({
		enabled: Boolean(Number(row.enabled)),
		allowSharedFiles: Boolean(Number(row.allow_shared_files)),
		requireConsent: Boolean(Number(row.require_consent)),
		embeddingMode: row.embedding_mode === "bm25" ? "bm25" : "local",
		maxFilesPerUser: Number(row.max_files_per_user),
		maxTotalBytes: Number(row.max_total_bytes),
		maxChunksPerQuery: Number(row.max_chunks_per_query),
		maxPromptTokens: Number(row.max_prompt_tokens),
	});
}

export async function saveRagPolicy(db: Db, input: Partial<RagPolicy>): Promise<RagPolicy> {
	const policy = normalizeRagPolicy({ ...(await getRagPolicy(db)), ...input });
	await upsert(db, "ep_rag_settings",
		["id", "enabled", "allow_shared_files", "require_consent", "embedding_mode", "max_files_per_user", "max_total_bytes", "max_chunks_per_query", "max_prompt_tokens", "updated_at"],
		["default", policy.enabled ? 1 : 0, policy.allowSharedFiles ? 1 : 0, policy.requireConsent ? 1 : 0, policy.embeddingMode, policy.maxFilesPerUser, policy.maxTotalBytes, policy.maxChunksPerQuery, policy.maxPromptTokens, Date.now()],
		["id"]);
	return policy;
}

/* ------------------------------------------------------------------ consent */

export async function getRagConsent(db: Db, userId: string): Promise<number | null> {
	await ensureRagTables(db);
	const row = await db.prepare(`SELECT consented_at FROM ep_rag_consents WHERE user_id = ? LIMIT 1`).bind(userId).first<{ consented_at: number }>();
	return row ? Number(row.consented_at) : null;
}

export async function recordRagConsent(db: Db, userId: string): Promise<void> {
	await ensureRagTables(db);
	await upsert(db, "ep_rag_consents", ["user_id", "consented_at", "version"], [userId, Date.now(), 1], ["user_id"]);
}

/** Revoking consent deletes the user's whole index, not just the flag. */
export async function revokeRagConsent(db: Db, userId: string): Promise<void> {
	await ensureRagTables(db);
	await db.prepare(`DELETE FROM ep_rag_chunks WHERE user_id = ?`).bind(userId).run();
	await db.prepare(`DELETE FROM ep_rag_documents WHERE user_id = ?`).bind(userId).run();
	await db.prepare(`DELETE FROM ep_rag_sources WHERE user_id = ?`).bind(userId).run();
	await db.prepare(`DELETE FROM ep_rag_consents WHERE user_id = ?`).bind(userId).run();
}

/* ------------------------------------------------------------------ sources */

export async function listRagSources(db: Db, userId: string): Promise<RagSourceRow[]> {
	await ensureRagTables(db);
	const { results } = await db.prepare(`SELECT * FROM ep_rag_sources WHERE user_id = ? ORDER BY created_at ASC LIMIT 500`).bind(userId).all<RagSourceRow>();
	return results ?? [];
}

export async function upsertRagSource(db: Db, input: { userId: string; itemId: string; kind: string; name: string }): Promise<RagSourceRow> {
	await ensureRagTables(db);
	const existing = await db.prepare(`SELECT * FROM ep_rag_sources WHERE user_id = ? AND item_id = ? LIMIT 1`).bind(input.userId, input.itemId).first<RagSourceRow>();
	const now = Date.now();
	const row: RagSourceRow = existing ?? {
		id: newId("ragsrc"), user_id: input.userId, item_id: input.itemId, kind: input.kind, name: input.name,
		status: "pending", file_count: 0, chunk_count: 0, error: null, last_indexed_at: null, created_at: now, updated_at: now,
	};
	row.kind = input.kind;
	row.name = input.name;
	row.updated_at = now;
	await upsert(db, "ep_rag_sources",
		["id", "user_id", "item_id", "kind", "name", "status", "file_count", "chunk_count", "error", "last_indexed_at", "created_at", "updated_at"],
		[row.id, row.user_id, row.item_id, row.kind, row.name, row.status, row.file_count, row.chunk_count, row.error, row.last_indexed_at, row.created_at, row.updated_at],
		["user_id", "item_id"]);
	return row;
}

export async function updateRagSource(db: Db, id: string, patch: Partial<Pick<RagSourceRow, "status" | "file_count" | "chunk_count" | "error" | "last_indexed_at" | "name">>): Promise<void> {
	const entries = Object.entries(patch);
	if (!entries.length) return;
	const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
	await db.prepare(`UPDATE ep_rag_sources SET ${assignments}, updated_at = ? WHERE id = ?`).bind(...entries.map(([, value]) => value), Date.now(), id).run();
}

export async function deleteRagSource(db: Db, userId: string, sourceId: string): Promise<RagSourceRow | null> {
	await ensureRagTables(db);
	const row = await db.prepare(`SELECT * FROM ep_rag_sources WHERE id = ? AND user_id = ? LIMIT 1`).bind(sourceId, userId).first<RagSourceRow>();
	if (!row) return null;
	await db.prepare(`DELETE FROM ep_rag_sources WHERE id = ? AND user_id = ?`).bind(sourceId, userId).run();
	return row;
}

/* ---------------------------------------------------------------- documents */

export async function listRagDocuments(db: Db, userId: string): Promise<RagDocumentRow[]> {
	await ensureRagTables(db);
	const { results } = await db.prepare(`SELECT * FROM ep_rag_documents WHERE user_id = ? LIMIT 5000`).bind(userId).all<RagDocumentRow>();
	return results ?? [];
}

export async function saveRagDocument(db: Db, input: RagDocumentRow): Promise<void> {
	await ensureRagTables(db);
	await upsert(db, "ep_rag_documents",
		["user_id", "item_id", "source_id", "owner_id", "name", "version_key", "size", "status", "chunk_count", "error", "indexed_at"],
		[input.user_id, input.item_id, input.source_id, input.owner_id, input.name, input.version_key, input.size, input.status, input.chunk_count, input.error, input.indexed_at],
		["user_id", "item_id"]);
}

/** Deletes one user's indexed copy of a file: document row and all its chunks. */
export async function deleteRagDocument(db: Db, userId: string, itemId: string): Promise<void> {
	await db.prepare(`DELETE FROM ep_rag_chunks WHERE user_id = ? AND item_id = ?`).bind(userId, itemId).run();
	await db.prepare(`DELETE FROM ep_rag_documents WHERE user_id = ? AND item_id = ?`).bind(userId, itemId).run();
}

/**
 * Permanent Drive deletion hook (called from deleteDriveItems): every user's
 * chunks, document rows and sources for the deleted items go with them.
 * Best-effort — a database without the RAG tables yet must not block deletes.
 */
export async function purgeRagItems(db: Db, itemIds: string[]): Promise<void> {
	if (!itemIds.length) return;
	try {
		for (let index = 0; index < itemIds.length; index += 50) {
			const slice = itemIds.slice(index, index + 50);
			const placeholders = slice.map(() => "?").join(", ");
			await db.prepare(`DELETE FROM ep_rag_chunks WHERE item_id IN (${placeholders})`).bind(...slice).run();
			await db.prepare(`DELETE FROM ep_rag_documents WHERE item_id IN (${placeholders})`).bind(...slice).run();
			await db.prepare(`DELETE FROM ep_rag_sources WHERE item_id IN (${placeholders})`).bind(...slice).run();
		}
	} catch {
		// Tables not created yet (nobody opted in): nothing to purge.
	}
}

/** Admin purge: drops every user's index (consents are kept). */
export async function purgeAllRagIndexes(db: Db): Promise<void> {
	await ensureRagTables(db);
	await db.prepare(`DELETE FROM ep_rag_chunks`).run();
	await db.prepare(`DELETE FROM ep_rag_documents`).run();
	await db.prepare(`DELETE FROM ep_rag_sources`).run();
}

/* ------------------------------------------------------------------- chunks */

export type RagChunkInput = { section: string; text: string; textNorm: string; tokenCount: number; embedding: SparseVector | null };

/** Replaces a file's chunks wholesale, so an edit never leaves stale text behind. */
export async function replaceRagChunks(db: Db, userId: string, itemId: string, versionKey: string, chunks: RagChunkInput[]): Promise<void> {
	await ensureRagTables(db);
	await db.prepare(`DELETE FROM ep_rag_chunks WHERE user_id = ? AND item_id = ?`).bind(userId, itemId).run();
	const now = Date.now();
	for (let index = 0; index < chunks.length; index += 1) {
		const chunk = chunks[index]!;
		await db.prepare(
			`INSERT INTO ep_rag_chunks (id, user_id, item_id, chunk_index, section, text, text_norm, token_count, embedding_json, version_key, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			newId("ragchunk"), userId, itemId, index, chunk.section, chunk.text, chunk.textNorm, chunk.tokenCount,
			chunk.embedding ? JSON.stringify(chunk.embedding) : null, versionKey, now,
		).run();
	}
}

/**
 * Lexical prefilter over the user's own chunks: the hashing embedding is
 * lexical too, so a chunk sharing no query term cannot rank anyway. This
 * keeps a query from loading the whole index.
 */
export async function findRagChunkCandidates(db: Db, userId: string, terms: string[], limit = 1_500): Promise<RagChunkRow[]> {
	await ensureRagTables(db);
	const usable = [...new Set(terms.filter((term) => term.length >= 2))].slice(0, 8);
	if (!usable.length) return [];
	const clauses = usable.map(() => `text_norm LIKE ? ESCAPE '!'`).join(" OR ");
	const patterns = usable.map((term) => `%${term.replace(/[!%_]/g, "!$&")}%`);
	const { results } = await db.prepare(
		`SELECT id, user_id, item_id, chunk_index, section, text, token_count, embedding_json, version_key
		 FROM ep_rag_chunks WHERE user_id = ? AND (${clauses}) LIMIT ?`,
	).bind(userId, ...patterns, limit).all<RagChunkRow>();
	return results ?? [];
}

export async function ragIndexTotals(db: Db, userId: string): Promise<{ documents: number; chunks: number; bytes: number; lastIndexedAt: number | null }> {
	await ensureRagTables(db);
	const docs = await db.prepare(
		`SELECT COUNT(*) AS documents, COALESCE(SUM(chunk_count), 0) AS chunks, COALESCE(SUM(size), 0) AS bytes, MAX(indexed_at) AS last_indexed_at
		 FROM ep_rag_documents WHERE user_id = ? AND status = 'indexed'`,
	).bind(userId).first<{ documents: number; chunks: number; bytes: number; last_indexed_at: number | null }>();
	return {
		documents: Number(docs?.documents ?? 0),
		chunks: Number(docs?.chunks ?? 0),
		bytes: Number(docs?.bytes ?? 0),
		lastIndexedAt: docs?.last_indexed_at ? Number(docs.last_indexed_at) : null,
	};
}
