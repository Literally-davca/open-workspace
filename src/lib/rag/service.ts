/*
 * Document context chat (RAG) service: opt-in indexing of chosen Drive files
 * and folders, and hybrid search over the user's own index.
 *
 * Guardrails, in order:
 * - Admin policy (store.ts) can switch the feature off, forbid indexing
 *   shared files, require consent, cap files/bytes and bound every query.
 * - Nothing is indexed by default. Only items the user explicitly selects
 *   (a file, or a folder with everything under it) become sources, and only
 *   after consent when the policy asks for it.
 * - Every query re-checks Drive ACL per candidate file: unsharing, trashing,
 *   editing (stale version) or moving a file out of an opted-in folder drops
 *   its chunks from that query's results. Permanent deletion purges chunks
 *   outright (deleteDriveItems → purgeRagItems).
 * - Indexing runs locally: text extraction + hashing embeddings, no provider
 *   call. The only tokens spent are the 6–10 chunks a query hands the model.
 */

import { getDb } from "@/db";
import { driveFileText } from "@/lib/agent/drive-file-text";
import type { SessionUser } from "@/lib/auth/types";
import { collectDriveDescendants, getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import type { DriveRow } from "@/lib/drive/types";
import { driveObjectKey } from "@/lib/drive/utils";
import { isQuarantined } from "@/lib/scanning/store";
import {
	RAG_CITATION_INSTRUCTION, chunkDocument, embedText, estimateIndex, filterAccessible, normalizeForSearch,
	notFoundResult, rankCandidates, selectHits, tokenize,
	type RagAccess, type RagCandidate, type RagEstimate, type RagPolicy, type RagSearchResult,
} from "./core";
import {
	deleteRagDocument, deleteRagSource, findRagChunkCandidates, getRagConsent, getRagPolicy, listRagDocuments,
	listRagSources, ragIndexTotals, recordRagConsent, replaceRagChunks, revokeRagConsent, saveRagDocument,
	updateRagSource, upsertRagSource, type RagSourceRow,
} from "./store";

export { getRagPolicy, recordRagConsent, revokeRagConsent };
export type { RagPolicy, RagSearchResult };

/** Per-file ceiling for indexing; the editors' own read cap is 32 MB. */
const MAX_INDEX_FILE_BYTES = 16 * 1024 * 1024;
/** Extracted-text ceiling per file (~500 chunks); beyond it the tail is skipped, noted on the document. */
const MAX_INDEX_TEXT_CHARS = 600_000;
/** Stale files refreshed inline during one search; the rest wait for reindex. */
const MAX_INLINE_REFRESH = 5;

export class RagError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

/** Version identity of a Drive file: revision bumps on every content write. */
export const ragVersionKey = (item: DriveRow) => `${item.revision}:${item.size}:${item.updatedAt.getTime()}`;

type ExpandedSelection = { roots: DriveRow[]; files: DriveRow[]; skippedShared: number };

/**
 * Resolves selected ids to the files they cover, with a Drive role check on
 * every root and every file. Missing and not-yours look the same (no probing).
 */
async function expandSelection(env: CloudflareEnv, user: SessionUser, itemIds: string[], policy: RagPolicy): Promise<ExpandedSelection> {
	const db = getDb(env);
	const roots: DriveRow[] = [];
	for (const itemId of [...new Set(itemIds)].slice(0, 100)) {
		const item = await getDriveItem(db, itemId);
		if (!item || !(await getDriveRole(db, user.id, item))) throw new RagError("Drive item not found", 404);
		roots.push(item);
	}
	const byId = new Map<string, DriveRow>();
	for (const root of roots) {
		if (root.kind === "file") byId.set(root.id, root);
	}
	const folders = roots.filter((root) => root.kind === "folder");
	if (folders.length) {
		for (const descendant of await collectDriveDescendants(db, folders.map((folder) => folder.id))) {
			if (descendant.kind === "file") byId.set(descendant.id, descendant);
		}
	}
	if (byId.size > 2_000) throw new RagError("This selection covers more than 2000 files; choose a smaller folder", 403);
	const files: DriveRow[] = [];
	let skippedShared = 0;
	for (const file of byId.values()) {
		if (file.trashedAt || file.uploadId) continue;
		if (!policy.allowSharedFiles && file.ownerId !== user.id) { skippedShared += 1; continue; }
		if (!(await getDriveRole(db, user.id, file))) continue;
		files.push(file);
	}
	return { roots, files, skippedShared };
}

/** Files currently covered by the user's opted-in sources (for ACL/coverage checks). */
async function coveredFileIds(env: CloudflareEnv, user: SessionUser, sources: RagSourceRow[], policy: RagPolicy): Promise<Set<string>> {
	if (!sources.length) return new Set();
	try {
		const expanded = await expandSelection(env, user, sources.map((source) => source.item_id), policy);
		return new Set(expanded.files.map((file) => file.id));
	} catch {
		// A source root was deleted or unshared: fall back to per-source expansion.
		const covered = new Set<string>();
		for (const source of sources) {
			try {
				const expanded = await expandSelection(env, user, [source.item_id], policy);
				for (const file of expanded.files) covered.add(file.id);
			} catch { /* source no longer accessible: covers nothing */ }
		}
		return covered;
	}
}

export async function estimateRagSelection(env: CloudflareEnv, user: SessionUser, itemIds: string[]): Promise<RagEstimate & { skippedShared: number; policy: RagPolicy }> {
	if (!user.driveEnabled) throw new RagError("Drive is disabled for this account", 403);
	const policy = await getRagPolicy(env.DB);
	if (!policy.enabled) throw new RagError("Document search is turned off by the administrator", 403);
	const expanded = await expandSelection(env, user, itemIds, policy);
	const totals = await ragIndexTotals(env.DB, user.id);
	const already = new Set((await listRagDocuments(env.DB, user.id)).map((doc) => doc.item_id));
	const fresh = expanded.files.filter((file) => !already.has(file.id));
	return { ...estimateIndex(fresh, policy, totals.documents, totals.bytes), skippedShared: expanded.skippedShared, policy };
}

async function indexOneFile(env: CloudflareEnv, user: SessionUser, file: DriveRow, sourceId: string, policy: RagPolicy): Promise<{ chunks: number; status: string; error: string | null }> {
	const versionKey = ragVersionKey(file);
	const base = {
		user_id: user.id, item_id: file.id, source_id: sourceId, owner_id: file.ownerId, name: file.name,
		version_key: versionKey, size: file.size, indexed_at: Date.now(),
	};
	const fail = async (status: string, error: string) => {
		await replaceRagChunks(env.DB, user.id, file.id, versionKey, []);
		await saveRagDocument(env.DB, { ...base, status, chunk_count: 0, error });
		return { chunks: 0, status, error };
	};
	if (file.size > MAX_INDEX_FILE_BYTES) return fail("skipped", "File is larger than 16 MB");
	if (await isQuarantined(env, file.id)) return fail("skipped", "File is quarantined by the antivirus scan");
	const object = await env.BUCKET.get(file.r2Key ?? driveObjectKey(file.ownerId, file.id));
	if (!object) return fail("skipped", "File has no stored content yet");
	let extracted;
	try {
		const bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
		extracted = await driveFileText(file.name, file.contentType, bytes, MAX_INDEX_TEXT_CHARS);
	} catch {
		return fail("error", "File could not be read");
	}
	if (!extracted) return fail("unreadable", "No readable text could be extracted from this file kind");
	const drafts = chunkDocument(extracted.text);
	await replaceRagChunks(env.DB, user.id, file.id, versionKey, drafts.map((draft) => ({
		section: draft.section,
		text: draft.text,
		textNorm: normalizeForSearch(`${file.name} ${draft.section} ${draft.text}`),
		tokenCount: draft.tokenCount,
		embedding: policy.embeddingMode === "local" ? embedText(draft.text) : null,
	})));
	await saveRagDocument(env.DB, {
		...base, status: "indexed", chunk_count: drafts.length,
		error: extracted.truncated ? "Only the first part of this long file was indexed" : null,
	});
	return { chunks: drafts.length, status: "indexed", error: null };
}

export type RagIndexOutcome = { sources: RagSourceRow[]; indexedFiles: number; chunks: number; skipped: { name: string; reason: string }[] };

/** Opts the selected files/folders in and indexes them now (synchronous, capped by policy). */
export async function indexRagSelection(env: CloudflareEnv, user: SessionUser, itemIds: string[], consent: boolean): Promise<RagIndexOutcome> {
	if (!user.driveEnabled) throw new RagError("Drive is disabled for this account", 403);
	const policy = await getRagPolicy(env.DB);
	if (!policy.enabled) throw new RagError("Document search is turned off by the administrator", 403);
	if (policy.requireConsent) {
		if (consent) await recordRagConsent(env.DB, user.id);
		else if (!(await getRagConsent(env.DB, user.id))) throw new RagError("Consent is required before indexing documents", 403);
	}
	const expanded = await expandSelection(env, user, itemIds, policy);
	const totals = await ragIndexTotals(env.DB, user.id);
	const existing = new Map((await listRagDocuments(env.DB, user.id)).map((doc) => [doc.item_id, doc]));
	const fresh = expanded.files.filter((file) => !existing.has(file.id));
	if (totals.documents + fresh.length > policy.maxFilesPerUser) {
		throw new RagError(`This would exceed the limit of ${policy.maxFilesPerUser} indexed files`, 403);
	}
	if (totals.bytes + fresh.reduce((sum, file) => sum + file.size, 0) > policy.maxTotalBytes) {
		throw new RagError("This would exceed the indexed-size limit set by the administrator", 403);
	}
	const sources: RagSourceRow[] = [];
	for (const root of expanded.roots) {
		sources.push(await upsertRagSource(env.DB, { userId: user.id, itemId: root.id, kind: root.kind, name: root.name }));
	}
	const sourceFor = (file: DriveRow) => sources.find((source) => source.item_id === file.id)?.id
		?? sources.find((source) => source.kind === "folder")?.id ?? sources[0]?.id ?? "";
	let indexedFiles = 0;
	let chunks = 0;
	const skipped: RagIndexOutcome["skipped"] = [];
	for (const file of expanded.files) {
		const outcome = await indexOneFile(env, user, file, sourceFor(file), policy);
		if (outcome.status === "indexed") { indexedFiles += 1; chunks += outcome.chunks; }
		else skipped.push({ name: file.name, reason: outcome.error ?? outcome.status });
	}
	const indexedDocs = new Map((await listRagDocuments(env.DB, user.id)).map((doc) => [doc.item_id, doc]));
	for (const source of sources) {
		const mine = expanded.files.filter((file) => sourceFor(file) === source.id);
		await updateRagSource(env.DB, source.id, {
			status: "indexed", file_count: mine.length,
			chunk_count: mine.reduce((sum, file) => sum + Number(indexedDocs.get(file.id)?.chunk_count ?? 0), 0),
			error: null, last_indexed_at: Date.now(),
		});
	}
	return { sources: await listRagSources(env.DB, user.id), indexedFiles, chunks, skipped };
}

/** Re-expands every source: indexes new/changed files, drops vanished ones. */
export async function reindexRagSources(env: CloudflareEnv, user: SessionUser): Promise<RagIndexOutcome> {
	const sources = await listRagSources(env.DB, user.id);
	if (!sources.length) return { sources, indexedFiles: 0, chunks: 0, skipped: [] };
	const policy = await getRagPolicy(env.DB);
	const covered = await coveredFileIds(env, user, sources, policy);
	for (const doc of await listRagDocuments(env.DB, user.id)) {
		if (!covered.has(doc.item_id)) await deleteRagDocument(env.DB, user.id, doc.item_id);
	}
	// Sources whose root was deleted or unshared cover nothing now; drop them
	// instead of failing the whole refresh on the first missing root.
	const db = getDb(env);
	const accessible: string[] = [];
	for (const source of sources) {
		const item = await getDriveItem(db, source.item_id);
		if (item && (await getDriveRole(db, user.id, item))) accessible.push(source.item_id);
		else await deleteRagSource(env.DB, user.id, source.id);
	}
	if (!accessible.length) return { sources: [], indexedFiles: 0, chunks: 0, skipped: [] };
	return indexRagSelection(env, user, accessible, false);
}

/** Removes one opt-in source and any indexed files no other source covers. */
export async function removeRagSource(env: CloudflareEnv, user: SessionUser, sourceId: string): Promise<void> {
	const removed = await deleteRagSource(env.DB, user.id, sourceId);
	if (!removed) throw new RagError("Indexed source not found", 404);
	const policy = await getRagPolicy(env.DB);
	const covered = await coveredFileIds(env, user, await listRagSources(env.DB, user.id), policy);
	for (const doc of await listRagDocuments(env.DB, user.id)) {
		if (!covered.has(doc.item_id)) await deleteRagDocument(env.DB, user.id, doc.item_id);
	}
}

export async function ragStatus(env: CloudflareEnv, user: SessionUser) {
	const [policy, consentAt, sources, totals, documents] = await Promise.all([
		getRagPolicy(env.DB),
		getRagConsent(env.DB, user.id),
		listRagSources(env.DB, user.id),
		ragIndexTotals(env.DB, user.id),
		listRagDocuments(env.DB, user.id),
	]);
	const db = getDb(env);
	let staleFiles = 0;
	for (const doc of documents.filter((entry) => entry.status === "indexed").slice(0, 500)) {
		const item = await getDriveItem(db, doc.item_id);
		if (!item || ragVersionKey(item) !== doc.version_key) staleFiles += 1;
	}
	return {
		policy,
		consented: consentAt !== null,
		consentAt,
		sources: sources.map((source) => ({
			id: source.id, itemId: source.item_id, kind: source.kind, name: source.name, status: source.status,
			fileCount: Number(source.file_count), chunkCount: Number(source.chunk_count), error: source.error,
			lastIndexedAt: source.last_indexed_at ? Number(source.last_indexed_at) : null,
		})),
		totals,
		staleFiles,
		documents: documents.map((doc) => ({
			itemId: doc.item_id, name: doc.name, status: doc.status, chunkCount: Number(doc.chunk_count),
			size: Number(doc.size), error: doc.error, indexedAt: doc.indexed_at ? Number(doc.indexed_at) : null,
		})),
	};
}

/**
 * Hybrid search over the user's index. ACL, source coverage and version are
 * re-checked for every candidate file on every query, so unsharing or
 * deleting a file removes it from results immediately.
 */
export async function searchRagDocuments(env: CloudflareEnv, user: SessionUser, query: string, requestedChunks?: number): Promise<RagSearchResult> {
	const policy = await getRagPolicy(env.DB);
	if (!policy.enabled || !user.driveEnabled) return notFoundResult(query, "disabled");
	if (policy.requireConsent && !(await getRagConsent(env.DB, user.id))) return notFoundResult(query, "no_consent");
	const sources = await listRagSources(env.DB, user.id);
	if (!sources.length) return notFoundResult(query, "no_index");
	const terms = tokenize(query);
	if (!terms.length) return notFoundResult(query, "no_match");

	const db = getDb(env);
	// Refresh a few edited files inline so answers use current text; the rest
	// are excluded by the version check below until the next reindex.
	const documents = await listRagDocuments(env.DB, user.id);
	let refreshed = 0;
	for (const doc of documents) {
		if (refreshed >= MAX_INLINE_REFRESH) break;
		if (doc.status !== "indexed") continue;
		const item = await getDriveItem(db, doc.item_id);
		if (item && item.kind === "file" && ragVersionKey(item) !== doc.version_key && (await getDriveRole(db, user.id, item))) {
			await indexOneFile(env, user, item, doc.source_id, policy).catch(() => undefined);
			refreshed += 1;
		}
	}

	const rows = await findRagChunkCandidates(env.DB, user.id, terms);
	if (!rows.length) return notFoundResult(query, "no_match");
	const covered = await coveredFileIds(env, user, sources, policy);
	const names = new Map((await listRagDocuments(env.DB, user.id)).map((doc) => [doc.item_id, doc.name]));
	const access = new Map<string, RagAccess>();
	for (const itemId of new Set(rows.map((row) => row.item_id))) {
		const item = await getDriveItem(db, itemId);
		access.set(itemId, {
			role: item && item.kind === "file" ? await getDriveRole(db, user.id, item) : null,
			versionKey: item ? ragVersionKey(item) : "",
			coveredBySource: covered.has(itemId),
		});
		if (item) names.set(itemId, item.name);
	}
	const accessible = filterAccessible(rows.map((row) => ({ ...row, itemId: row.item_id, versionKey: row.version_key })), access);
	if (!accessible.length) return notFoundResult(query, "no_match");
	const candidates: RagCandidate[] = accessible.map((row) => ({
		id: row.id,
		itemId: row.item_id,
		fileName: names.get(row.item_id) ?? "document",
		section: row.section,
		text: row.text,
		tokenCount: Number(row.token_count),
		embedding: row.embedding_json ? (() => { try { return JSON.parse(row.embedding_json) as RagCandidate["embedding"]; } catch { return null; } })() : null,
	}));
	const hits = rankCandidates(query, candidates, policy.embeddingMode === "local");
	const { selected, promptTokens } = selectHits(hits, requestedChunks ?? policy.maxChunksPerQuery, policy.maxPromptTokens);
	if (!selected.length) return notFoundResult(query, "no_match");
	return {
		found: true,
		query,
		promptTokens,
		chunks: selected.map((hit) => ({
			citation: hit.citation, fileId: hit.itemId, fileName: hit.fileName, section: hit.section,
			score: Math.round(hit.score * 1000) / 1000, text: hit.text,
		})),
		instruction: RAG_CITATION_INSTRUCTION,
	};
}
