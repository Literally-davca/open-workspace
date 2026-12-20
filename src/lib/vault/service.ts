/*
 * OpenVault service: policy resolution, index capture from the live source
 * tables, search over the index, export creation and retention purge.
 *
 * Capture reads the real schemas:
 * - mail:  `messages` (user_id, from_addr/to_addr/cc_addr, subject,
 *          text_body, created_at in epoch *seconds* — drizzle timestamp kit)
 * - drive: `drive_items` (owner_id, name, kind, size, content_type,
 *          revision, trashed_at/created_at/updated_at in epoch seconds);
 *          file bytes are NOT copied — metadata snapshot only
 * - chat:  `ep_chat_messages` (user_id, author_name, body, room_id,
 *          created_at in epoch *milliseconds*)
 * - ai:    `agent_conversations` + `agent_chat_messages` (epoch seconds),
 *          captured only when an admin enabled the ai policy
 *
 * The index is a snapshot: later edits/deletes in the source do not rewrite
 * history until the next capture run refreshes the row, and a source delete
 * does not remove the vault copy (that is the point of preservation; the
 * retention purge is the only way content leaves the vault).
 */

import { getDb } from "@/db";
import { recordAudit } from "@/lib/audit/audit-log";
import { isMissingTableError } from "@/lib/database-errors";
import { deleteDriveItems } from "@/lib/drive/access";
import type { DriveRow } from "@/lib/drive/types";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { newId } from "@/lib/ids";
import {
	VAULT_EXPORT_MAX_ITEMS,
	VAULT_INDEX_BATCH,
	VAULT_PURGE_BATCH,
	anyHoldMatches,
	buildManifest,
	capContent,
	computeItemHash,
	expiryCutoff,
	mergePolicies,
	retentionCandidates,
	type ManifestItem,
	type VaultPolicy,
	type VaultSearchCriteria,
	type VaultSource,
} from "./core";
import { activeHoldsOrEmpty, VaultHoldError } from "./holds";
import {
	VAULT_ITEM_COLS,
	countVaultItems,
	ensureVaultTables,
	insertExport,
	listStoredPolicies,
	markVaultItemPurged,
	upsertVaultItem,
	type VaultItemRow,
} from "./store";

type Db = CloudflareEnv["DB"];

export class VaultError extends Error {
	readonly status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.name = "VaultError";
		this.status = status;
	}
}

export async function getPolicies(db: Db): Promise<VaultPolicy[]> {
	const stored = await listStoredPolicies(db);
	return mergePolicies(
		stored.map((row) => ({
			source: row.source as VaultSource,
			enabled: Number(row.enabled) === 1,
			retentionDays: row.retention_days === null ? null : Number(row.retention_days),
		})),
	);
}

export async function vaultOverview(db: Db) {
	const [policies, counts] = await Promise.all([getPolicies(db), countVaultItems(db)]);
	return { policies, counts };
}

/* ------------------------------------------------------------------ */
/* Index capture                                                       */
/* ------------------------------------------------------------------ */

type CaptureRow = {
	sourceItemId: string;
	ownerId: string;
	title: string;
	participants: string;
	itemCreatedAt: number;
	content: string;
	metadata: Record<string, unknown>;
	sizeBytes: number;
};

async function captureRows(db: Db, source: VaultSource, rows: CaptureRow[], now: number): Promise<number> {
	let captured = 0;
	for (const row of rows) {
		const capped = capContent(row.content);
		const contentHash = await computeItemHash({
			source,
			sourceItemId: row.sourceItemId,
			ownerId: row.ownerId,
			title: row.title,
			participants: row.participants,
			itemCreatedAt: row.itemCreatedAt,
			content: capped.text,
			metadata: row.metadata,
		});
		await upsertVaultItem(db, {
			source,
			sourceItemId: row.sourceItemId,
			ownerId: row.ownerId,
			title: row.title.slice(0, 1000),
			participants: row.participants.slice(0, 2000),
			itemCreatedAt: row.itemCreatedAt,
			snapshotAt: now,
			contentHash,
			contentText: capped.text,
			metadataJson: JSON.stringify({ ...row.metadata, contentTruncated: capped.truncated }),
			sizeBytes: row.sizeBytes,
		});
		captured += 1;
	}
	return captured;
}

/**
 * Rows not yet in the index first (oldest first, so repeated runs walk the
 * whole backlog), then — once everything is captured — the newest rows so
 * edits refresh. `join`/`order` differ per source table.
 */
async function unindexedFirst<T>(
	db: Db,
	source: VaultSource,
	selectSql: string,
	refreshSql: string,
): Promise<T[]> {
	const { results } = await db
		.prepare(selectSql)
		.bind(source, VAULT_INDEX_BATCH)
		.all<T>()
		.catch((error: unknown) => {
			if (isMissingTableError(error)) return { results: [] as T[] };
			throw error;
		});
	if ((results ?? []).length) return results ?? [];
	const refreshed = await db
		.prepare(refreshSql)
		.bind(VAULT_INDEX_BATCH)
		.all<T>()
		.catch((error: unknown) => {
			if (isMissingTableError(error)) return { results: [] as T[] };
			throw error;
		});
	return refreshed.results ?? [];
}

async function captureMail(db: Db, now: number): Promise<number> {
	type Row = {
		id: string; user_id: string; mailbox_id: string | null; direction: string;
		from_addr: string; to_addr: string; cc_addr: string | null; subject: string | null;
		text_body: string | null; status: string; thread_id: string | null; created_at: number;
	};
	const cols =
		"m.id, m.user_id, m.mailbox_id, m.direction, m.from_addr, m.to_addr, m.cc_addr, m.subject, m.text_body, m.status, m.thread_id, m.created_at";
	const rows = await unindexedFirst<Row>(
		db,
		"mail",
		`SELECT ${cols} FROM messages m LEFT JOIN ep_vault_items v ON v.source = ? AND v.source_item_id = m.id
		 WHERE v.id IS NULL ORDER BY m.created_at ASC LIMIT ?`,
		`SELECT ${cols} FROM messages m ORDER BY m.created_at DESC LIMIT ?`,
	);
	return captureRows(
		db,
		"mail",
		rows.map((row) => ({
			sourceItemId: row.id,
			ownerId: row.user_id,
			title: row.subject ?? "(no subject)",
			participants: [row.from_addr, row.to_addr, row.cc_addr ?? ""].filter(Boolean).join(" "),
			itemCreatedAt: Number(row.created_at) * 1000,
			content: row.text_body ?? "",
			metadata: {
				direction: row.direction,
				mailboxId: row.mailbox_id,
				status: row.status,
				threadId: row.thread_id,
				from: row.from_addr,
				to: row.to_addr,
				cc: row.cc_addr,
			},
			sizeBytes: (row.text_body ?? "").length,
		})),
		now,
	);
}

async function captureDrive(db: Db, now: number): Promise<number> {
	type Row = {
		id: string; owner_id: string; parent_id: string | null; kind: string; name: string;
		r2_key: string | null; size: number; content_type: string; revision: number;
		trashed_at: number | null; created_at: number; updated_at: number;
	};
	const cols =
		"d.id, d.owner_id, d.parent_id, d.kind, d.name, d.r2_key, d.size, d.content_type, d.revision, d.trashed_at, d.created_at, d.updated_at";
	const rows = await unindexedFirst<Row>(
		db,
		"drive",
		`SELECT ${cols} FROM drive_items d LEFT JOIN ep_vault_items v ON v.source = ? AND v.source_item_id = d.id
		 WHERE v.id IS NULL ORDER BY d.created_at ASC LIMIT ?`,
		`SELECT ${cols} FROM drive_items d ORDER BY d.updated_at DESC LIMIT ?`,
	);
	return captureRows(
		db,
		"drive",
		rows.map((row) => ({
			sourceItemId: row.id,
			ownerId: row.owner_id,
			title: row.name,
			participants: "",
			itemCreatedAt: Number(row.created_at) * 1000,
			// Metadata snapshot only; the bytes stay in Drive storage and the
			// hash covers the metadata below (name/kind/size/revision/...).
			content: "",
			metadata: {
				kind: row.kind,
				parentId: row.parent_id,
				contentType: row.content_type,
				size: Number(row.size),
				revision: Number(row.revision),
				r2Key: row.r2_key,
				trashedAt: row.trashed_at === null ? null : Number(row.trashed_at) * 1000,
				updatedAt: Number(row.updated_at) * 1000,
			},
			sizeBytes: Number(row.size),
		})),
		now,
	);
}

async function captureChat(db: Db, now: number): Promise<number> {
	type Row = {
		id: string; room_id: string; thread_id: string | null; user_id: string;
		author_name: string; body: string; attachment_url: string | null; created_at: number;
	};
	const cols = "c.id, c.room_id, c.thread_id, c.user_id, c.author_name, c.body, c.attachment_url, c.created_at";
	const rows = await unindexedFirst<Row>(
		db,
		"chat",
		`SELECT ${cols} FROM ep_chat_messages c LEFT JOIN ep_vault_items v ON v.source = ? AND v.source_item_id = c.id
		 WHERE v.id IS NULL ORDER BY c.created_at ASC LIMIT ?`,
		`SELECT ${cols} FROM ep_chat_messages c ORDER BY c.created_at DESC LIMIT ?`,
	);
	return captureRows(
		db,
		"chat",
		rows.map((row) => ({
			sourceItemId: row.id,
			ownerId: row.user_id,
			title: row.body.slice(0, 120),
			participants: row.author_name,
			// ep_chat_messages timestamps are epoch milliseconds already.
			itemCreatedAt: Number(row.created_at),
			content: row.body,
			metadata: { roomId: row.room_id, threadId: row.thread_id, attachmentUrl: row.attachment_url },
			sizeBytes: row.body.length,
		})),
		now,
	);
}

async function captureAi(db: Db, now: number): Promise<number> {
	type Conv = { id: string; user_id: string; title: string; created_at: number; updated_at: number };
	const cols = "a.id, a.user_id, a.title, a.created_at, a.updated_at";
	const conversations = await unindexedFirst<Conv>(
		db,
		"ai",
		`SELECT ${cols} FROM agent_conversations a LEFT JOIN ep_vault_items v ON v.source = ? AND v.source_item_id = a.id
		 WHERE v.id IS NULL ORDER BY a.created_at ASC LIMIT ?`,
		`SELECT ${cols} FROM agent_conversations a ORDER BY a.updated_at DESC LIMIT ?`,
	);
	const rows: CaptureRow[] = [];
	for (const conv of conversations) {
		const { results } = await db
			.prepare(
				"SELECT role, content, created_at FROM agent_chat_messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 500",
			)
			.bind(conv.id)
			.all<{ role: string; content: string; created_at: number }>()
			.catch(() => ({ results: [] as { role: string; content: string; created_at: number }[] }));
		const messages = results ?? [];
		const content = messages.map((message) => `${message.role}: ${message.content}`).join("\n\n");
		rows.push({
			sourceItemId: conv.id,
			ownerId: conv.user_id,
			title: conv.title,
			participants: "",
			itemCreatedAt: Number(conv.created_at) * 1000,
			content,
			metadata: { messageCount: messages.length, updatedAt: Number(conv.updated_at) * 1000 },
			sizeBytes: content.length,
		});
	}
	return captureRows(db, "ai", rows, now);
}

const CAPTURERS: Record<VaultSource, (db: Db, now: number) => Promise<number>> = {
	mail: captureMail,
	drive: captureDrive,
	chat: captureChat,
	ai: captureAi,
};

export type VaultIndexResult = {
	captured: Record<string, number>;
	skipped: VaultSource[];
	/** Per-source failures; one broken source must not abort the others. */
	errors: { source: VaultSource; error: string }[];
	ranAt: number;
};

/** One capture run over every enabled source. Disabled sources are skipped. */
export async function runVaultIndex(
	env: CloudflareEnv,
	actorUserId: string,
	now = Date.now(),
): Promise<VaultIndexResult> {
	await ensureVaultTables(env.DB);
	const policies = await getPolicies(env.DB);
	const captured: Record<string, number> = {};
	const skipped: VaultSource[] = [];
	const errors: VaultIndexResult["errors"] = [];
	for (const policy of policies) {
		if (!policy.enabled) {
			skipped.push(policy.source);
			continue;
		}
		try {
			captured[policy.source] = await CAPTURERS[policy.source](env.DB, now);
		} catch (error) {
			// Report the failing source and keep going: previously one source
			// throwing failed the whole run with a generic UI error, hid the
			// sources that had already captured, and left counts stale.
			errors.push({
				source: policy.source,
				error: error instanceof Error ? error.message : "Indexing failed",
			});
		}
	}
	await recordAudit(env, {
		actorUserId,
		action: "vault.index_run",
		metadata: {
			mail: captured.mail ?? 0,
			drive: captured.drive ?? 0,
			chat: captured.chat ?? 0,
			ai: captured.ai ?? 0,
			errors: errors.length,
		},
	});
	return { captured, skipped, errors, ranAt: now };
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function escapeLike(value: string): string {
	// '!' escape like the rest of the codebase: a backslash ESCAPE literal
	// is not portable to MySQL string parsing.
	return value.replace(/[!%_]/g, (ch) => `!${ch}`);
}

export async function searchVaultItems(
	db: Db,
	criteria: VaultSearchCriteria,
): Promise<VaultItemRow[]> {
	const where = ["state = 'indexed'"];
	const binds: unknown[] = [];
	if (criteria.source) {
		where.push("source = ?");
		binds.push(criteria.source);
	}
	if (criteria.ownerId) {
		where.push("owner_id = ?");
		binds.push(criteria.ownerId);
	}
	if (criteria.from !== null) {
		where.push("item_created_at >= ?");
		binds.push(criteria.from);
	}
	if (criteria.to !== null) {
		where.push("item_created_at <= ?");
		binds.push(criteria.to);
	}
	if (criteria.query) {
		const like = `%${escapeLike(criteria.query.toLowerCase())}%`;
		where.push(
			"(LOWER(title) LIKE ? ESCAPE '!' OR LOWER(participants) LIKE ? ESCAPE '!' OR LOWER(content_text) LIKE ? ESCAPE '!')",
		);
		binds.push(like, like, like);
	}
	binds.push(Math.min(criteria.limit, VAULT_EXPORT_MAX_ITEMS));
	const { results } = await db
		.prepare(
			`SELECT ${VAULT_ITEM_COLS} FROM ep_vault_items WHERE ${where.join(" AND ")} ORDER BY item_created_at DESC LIMIT ?`,
		)
		.bind(...binds)
		.all<VaultItemRow>();
	return results ?? [];
}

export function serializeVaultItem(row: VaultItemRow, held: boolean) {
	return {
		id: row.id,
		source: row.source,
		sourceItemId: row.source_item_id,
		ownerId: row.owner_id,
		title: row.title,
		participants: row.participants,
		itemCreatedAt: Number(row.item_created_at),
		snapshotAt: Number(row.snapshot_at),
		contentHash: row.content_hash,
		sizeBytes: Number(row.size_bytes),
		state: row.state,
		held,
	};
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export async function createVaultExport(
	env: CloudflareEnv,
	actorUserId: string,
	input: { criteria?: VaultSearchCriteria; itemIds?: string[] },
	now = Date.now(),
): Promise<{ id: string; itemCount: number; manifestHash: string }> {
	await ensureVaultTables(env.DB);
	let rows: VaultItemRow[];
	let criteriaRecord: Record<string, unknown>;
	if (input.itemIds?.length) {
		const ids = [...new Set(input.itemIds)].slice(0, VAULT_EXPORT_MAX_ITEMS);
		const placeholders = ids.map(() => "?").join(", ");
		const { results } = await env.DB
			.prepare(
				`SELECT ${VAULT_ITEM_COLS} FROM ep_vault_items WHERE state = 'indexed' AND id IN (${placeholders})`,
			)
			.bind(...ids)
			.all<VaultItemRow>();
		rows = results ?? [];
		criteriaRecord = { itemIds: ids };
	} else if (input.criteria) {
		rows = await searchVaultItems(env.DB, { ...input.criteria, limit: VAULT_EXPORT_MAX_ITEMS });
		criteriaRecord = { ...input.criteria };
	} else {
		throw new VaultError("Export needs search criteria or itemIds");
	}
	if (!rows.length) throw new VaultError("Nothing to export: the selection is empty");

	const items: ManifestItem[] = rows.map((row) => {
		let metadata: Record<string, unknown> = {};
		try {
			metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
		} catch {
			metadata = {};
		}
		return {
			source: row.source as VaultSource,
			sourceItemId: row.source_item_id,
			ownerId: row.owner_id,
			title: row.title,
			participants: row.participants,
			itemCreatedAt: Number(row.item_created_at),
			contentHash: row.content_hash,
			content: row.content_text,
			metadata,
		};
	});
	const exportId = newId("vexport");
	const manifest = await buildManifest({
		exportId,
		createdAt: now,
		createdBy: actorUserId,
		criteria: criteriaRecord,
		items,
	});
	await insertExport(env.DB, {
		id: exportId,
		createdBy: actorUserId,
		createdAt: now,
		criteriaJson: JSON.stringify(criteriaRecord),
		itemCount: manifest.itemCount,
		manifestHash: manifest.manifestHash,
		manifestJson: JSON.stringify(manifest),
	});
	await recordAudit(env, {
		actorUserId,
		action: "vault.export_created",
		metadata: { exportId, itemCount: manifest.itemCount, manifest: manifest.manifestHash },
	});
	return { id: exportId, itemCount: manifest.itemCount, manifestHash: manifest.manifestHash };
}

/* ------------------------------------------------------------------ */
/* Retention                                                           */
/* ------------------------------------------------------------------ */

export type RetentionCandidate = ReturnType<typeof serializeVaultItem> & { retentionDays: number };

/** Dry-run: expired, non-held items per policy. Deletes nothing. */
export async function listRetentionCandidates(
	db: Db,
	now = Date.now(),
	limit = 200,
): Promise<RetentionCandidate[]> {
	const policies = await getPolicies(db);
	const holds = await activeHoldsOrEmpty(db);
	const out: RetentionCandidate[] = [];
	for (const policy of policies) {
		const cutoff = expiryCutoff(policy, now);
		if (cutoff === null) continue;
		const { results } = await db
			.prepare(
				`SELECT ${VAULT_ITEM_COLS} FROM ep_vault_items
				 WHERE state = 'indexed' AND source = ? AND item_created_at < ?
				 ORDER BY item_created_at ASC LIMIT ?`,
			)
			.bind(policy.source, cutoff, limit)
			.all<VaultItemRow>();
		const rows = results ?? [];
		const candidates = retentionCandidates(
			rows.map((row) => ({
				row,
				source: row.source as VaultSource,
				ownerId: row.owner_id,
				sourceItemId: row.source_item_id,
				itemCreatedAt: Number(row.item_created_at),
			})),
			policies,
			holds,
			now,
		);
		for (const candidate of candidates) {
			out.push({ ...serializeVaultItem(candidate.row, false), retentionDays: policy.retentionDays ?? 0 });
		}
	}
	return out.slice(0, limit);
}

async function purgeSourceItem(env: CloudflareEnv, row: VaultItemRow): Promise<void> {
	const db = env.DB;
	switch (row.source) {
		case "mail": {
			const message = await db
				.prepare("SELECT raw_r2_key FROM messages WHERE id = ? LIMIT 1")
				.bind(row.source_item_id)
				.first<{ raw_r2_key: string | null }>()
				.catch(() => null);
			if (message) {
				await deleteMessageWithObjects(env, getDb(env), row.source_item_id, message.raw_r2_key);
			}
			return;
		}
		case "drive": {
			const item = await db
				.prepare(
					"SELECT id, owner_id, parent_id, kind, name, r2_key, size, content_type, revision, trashed_at, created_at, updated_at FROM drive_items WHERE id = ? LIMIT 1",
				)
				.bind(row.source_item_id)
				.first<Record<string, unknown>>()
				.catch(() => null);
			if (item) {
				const driveRow = {
					id: item.id,
					ownerId: item.owner_id,
					parentId: item.parent_id,
					kind: item.kind,
					name: item.name,
					r2Key: item.r2_key,
					size: Number(item.size),
					contentType: item.content_type,
					revision: Number(item.revision),
					trashedAt: item.trashed_at === null ? null : new Date(Number(item.trashed_at) * 1000),
					createdAt: new Date(Number(item.created_at) * 1000),
					updatedAt: new Date(Number(item.updated_at) * 1000),
				} as unknown as DriveRow;
				await deleteDriveItems(env, [driveRow]);
			}
			return;
		}
		case "chat":
			await db
				.prepare("DELETE FROM ep_chat_messages WHERE id = ?")
				.bind(row.source_item_id)
				.run()
				.catch((error: unknown) => {
					if (!isMissingTableError(error)) throw error;
				});
			return;
		case "ai":
			await db
				.prepare("DELETE FROM agent_chat_messages WHERE conversation_id = ?")
				.bind(row.source_item_id)
				.run()
				.catch((error: unknown) => {
					if (!isMissingTableError(error)) throw error;
				});
			await db.prepare("DELETE FROM agent_conversations WHERE id = ?").bind(row.source_item_id).run();
			return;
		default:
			throw new VaultError(`Unknown vault source: ${row.source}`);
	}
}

/**
 * Explicit admin purge: deletes expired items from their source and
 * tombstones the vault row (metadata + hash stay, content goes). Held
 * items are re-checked here and never touched; the source delete paths
 * enforce holds a second time.
 */
export async function purgeRetention(
	env: CloudflareEnv,
	actorUserId: string,
	now = Date.now(),
): Promise<{ purged: number; heldSkipped: number; errors: string[] }> {
	await ensureVaultTables(env.DB);
	const candidates = await listRetentionCandidates(env.DB, now, VAULT_PURGE_BATCH);
	const holds = await activeHoldsOrEmpty(env.DB);
	let purged = 0;
	let heldSkipped = 0;
	const errors: string[] = [];
	for (const candidate of candidates) {
		if (anyHoldMatches(holds, candidate.source as VaultSource, candidate.ownerId, candidate.sourceItemId)) {
			heldSkipped += 1;
			continue;
		}
		const { results } = await env.DB
			.prepare(`SELECT ${VAULT_ITEM_COLS} FROM ep_vault_items WHERE id = ? LIMIT 1`)
			.bind(candidate.id)
			.all<VaultItemRow>();
		const row = (results ?? [])[0];
		if (!row || row.state !== "indexed") continue;
		try {
			await purgeSourceItem(env, row);
			await markVaultItemPurged(env.DB, row.id);
			purged += 1;
		} catch (error) {
			if (error instanceof VaultHoldError) heldSkipped += 1;
			else errors.push(`${row.source}:${row.source_item_id}: ${error instanceof Error ? error.message : "failed"}`);
		}
	}
	await recordAudit(env, {
		actorUserId,
		action: "vault.retention_purged",
		metadata: { purged, heldSkipped, errorCount: errors.length },
	});
	return { purged, heldSkipped, errors };
}
