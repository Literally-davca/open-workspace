/*
 * Drive full-text content search service: indexing (upload hook + background
 * sweep + admin reindex) and permission-checked search.
 *
 * Extraction reuses what already exists, in this order:
 * 1. driveFileText — PDF text layer, Office/OpenDocument (docx/xlsx/pptx,
 *    odt/ods/odp, RTF), native Docs/Sheets/Slides and plain text.
 * 2. When that yields nothing (scanned PDF, image) and OCR is enabled, the
 *    OpenGuard extractor with David's chain: PaddleOCR (RapidOCR/ONNX
 *    sidecar) -> Tesseract sidecar -> PDF text layer. No OCR engine is
 *    bundled; with OCR_PROFILE off, scans simply stay unindexed and the
 *    row says so (status skipped, source skipped-no-ocr).
 *
 * Limits: files over settings.maxFileBytes (default 16 MB) are never
 * buffered; extracted text is capped at settings.maxTextChars; quarantined
 * files are never indexed. Search re-checks the Drive role, trash state
 * and version of every candidate, so unsharing/trashing/editing a file
 * removes or refreshes its hit immediately.
 */

import { getDb } from "@/db";
import { driveFileText } from "@/lib/agent/drive-file-text";
import type { SessionUser } from "@/lib/auth/types";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import type { DriveRow } from "@/lib/drive/types";
import { driveObjectKey } from "@/lib/drive/utils";
import { extractGuardText, ocrProfileConfigured } from "@/lib/guard/ocr";
import { isQuarantined } from "@/lib/scanning/store";
import {
	driveTextVersionKey, isIndexableDriveFile, makeSnippet, needsOcr, normalizeForSearch,
	rankDriveTextHits, tokenize, type DriveTextHit, type DriveTextSettings,
} from "./core";
import {
	driveTextIndexStatus, ensureDriveTextTables, findDriveTextCandidates, getDriveTextRow,
	getDriveTextSettings, purgeDriveTextIndex, saveDriveTextRow, saveDriveTextSettings,
	type DriveTextRow,
} from "./store";

export { getDriveTextSettings, saveDriveTextSettings, purgeDriveTextIndex };
export type { DriveTextHit, DriveTextSettings };

export type DriveTextIndexOutcome = { status: string; source: string; chars: number; error: string | null };

function baseRow(item: DriveRow): DriveTextRow {
	return {
		item_id: item.id, owner_id: item.ownerId, name: item.name, content_type: item.contentType,
		version_key: driveTextVersionKey(item), revision: item.revision, size: item.size,
		status: "pending", source: "", text: "", text_norm: "", char_count: 0, error: null,
		indexed_at: null, updated_at: Date.now(),
	};
}

async function saveOutcome(env: CloudflareEnv, item: DriveRow, outcome: DriveTextIndexOutcome, text = ""): Promise<DriveTextIndexOutcome> {
	await saveDriveTextRow(env.DB, {
		...baseRow(item),
		status: outcome.status, source: outcome.source, text,
		text_norm: text ? normalizeForSearch(text) : "",
		char_count: text.length, error: outcome.error,
		indexed_at: outcome.status === "indexed" ? Date.now() : null,
	});
	return outcome;
}

/** Indexes one Drive file now. Never throws for a bad file; the row records why. */
export async function indexDriveFile(env: CloudflareEnv, item: DriveRow, settings?: DriveTextSettings): Promise<DriveTextIndexOutcome> {
	const config = settings ?? (await getDriveTextSettings(env.DB));
	if (!config.enabled) return { status: "skipped", source: "disabled", chars: 0, error: "Content indexing is turned off by the administrator" };
	if (item.kind !== "file" || item.trashedAt || item.uploadId) {
		return saveOutcome(env, item, { status: "skipped", source: "not-a-file", chars: 0, error: "Not a finished Drive file" });
	}
	if (!isIndexableDriveFile(item.name, item.contentType)) {
		return saveOutcome(env, item, { status: "skipped", source: "unsupported", chars: 0, error: "This file kind has no extractable text" });
	}
	if (item.size > config.maxFileBytes) {
		return saveOutcome(env, item, { status: "skipped", source: "too-large", chars: 0, error: `File is larger than ${Math.round(config.maxFileBytes / 1024 / 1024)} MB` });
	}
	if (await isQuarantined(env, item.id).catch(() => true)) {
		return saveOutcome(env, item, { status: "skipped", source: "quarantined", chars: 0, error: "File is quarantined by the antivirus scan" });
	}
	const object = await env.BUCKET.get(item.r2Key ?? driveObjectKey(item.ownerId, item.id)).catch(() => null);
	if (!object) return saveOutcome(env, item, { status: "skipped", source: "no-content", chars: 0, error: "File has no stored content yet" });

	let bytes: Uint8Array;
	try {
		bytes = decryptDriveBytes(new Uint8Array(await object.arrayBuffer()), env);
	} catch {
		return saveOutcome(env, item, { status: "error", source: "read", chars: 0, error: "File could not be read" });
	}

	let text = "";
	let source = "";
	try {
		const extracted = await driveFileText(item.name, item.contentType, bytes, config.maxTextChars);
		if (extracted?.text.trim()) {
			text = extracted.text;
			source = extracted.kind === "pdf" ? "text-layer" : extracted.kind;
		}
	} catch {
		// Fall through to OCR / skipped below; a broken extractor must not fail the sweep.
	}

	const pdfLike = item.contentType === "application/pdf" || /\.pdf$/i.test(item.name);
	if (!text && config.ocrEnabled && (pdfLike || needsOcr(item.name, item.contentType))) {
		// PaddleOCR -> Tesseract -> text layer (src/lib/guard/ocr.ts). The guard
		// extractor caps at its own scan limit; we cap again to the index limit.
		const ocr = await extractGuardText(env, { bytes, contentType: item.contentType, name: item.name }).catch(() => null);
		if (ocr?.text?.trim()) {
			text = ocr.text;
			source = ocr.status;
		} else if (ocr) {
			return saveOutcome(env, item, { status: "skipped", source: ocr.status, chars: 0, error: ocr.status === "skipped-no-ocr" ? "Scanned file: no OCR profile is configured (OCR_PROFILE)" : "No text could be extracted" });
		}
	}

	if (!text.trim()) {
		return saveOutcome(env, item, { status: "skipped", source: source || "no-text", chars: 0, error: "No readable text could be extracted from this file" });
	}
	const capped = text.slice(0, config.maxTextChars);
	return saveOutcome(env, item, { status: "indexed", source, chars: capped.length, error: text.length > capped.length ? "Only the first part of this long file was indexed" : null }, capped);
}

/** Upload/editor hook: index by id, fire-and-forget safe (the sweep is the backstop). */
export async function indexDriveFileById(env: CloudflareEnv, itemId: string): Promise<DriveTextIndexOutcome | null> {
	const item = await getDriveItem(getDb(env), itemId).catch(() => null);
	if (!item) return null;
	return indexDriveFile(env, item);
}

/** Ids of files with no index row or a stale revision/size, newest first. */
async function staleItemIds(env: CloudflareEnv, limit: number): Promise<string[]> {
	await ensureDriveTextTables(env.DB);
	const { results } = await env.DB.prepare(
		`SELECT d.id AS id FROM drive_items d
		 LEFT JOIN ep_drive_text_index t ON t.item_id = d.id
		 WHERE d.kind = 'file' AND d.trashed_at IS NULL AND d.upload_id IS NULL
		   AND (t.item_id IS NULL OR t.revision <> d.revision OR t.size <> d.size)
		 ORDER BY d.updated_at DESC LIMIT ?`,
	).bind(limit).all<{ id: string }>();
	return (results ?? []).map((row) => row.id);
}

export async function driveTextPendingCount(env: CloudflareEnv): Promise<number> {
	await ensureDriveTextTables(env.DB);
	const row = await env.DB.prepare(
		`SELECT COUNT(*) AS n FROM drive_items d
		 LEFT JOIN ep_drive_text_index t ON t.item_id = d.id
		 WHERE d.kind = 'file' AND d.trashed_at IS NULL AND d.upload_id IS NULL
		   AND (t.item_id IS NULL OR t.revision <> d.revision OR t.size <> d.size)`,
	).first<{ n: number }>().catch(() => null);
	return Number(row?.n ?? 0);
}

/**
 * Background indexing: one bounded batch per tick (scheduled jobs), so a
 * large Drive backfills gradually instead of in one request. Also drops
 * index rows whose file was permanently deleted outside deleteDriveItems.
 */
export async function runDriveTextIndexSweep(env: CloudflareEnv, batch?: number): Promise<{ indexed: number; skipped: number; errors: number; pending: number }> {
	const settings = await getDriveTextSettings(env.DB);
	if (!settings.enabled) return { indexed: 0, skipped: 0, errors: 0, pending: 0 };
	await env.DB.prepare(
		`DELETE FROM ep_drive_text_index WHERE item_id NOT IN (SELECT id FROM drive_items)`,
	).run().catch(() => undefined);
	const ids = await staleItemIds(env, batch ?? settings.sweepBatch);
	const db = getDb(env);
	let indexed = 0;
	let skipped = 0;
	let errors = 0;
	for (const id of ids) {
		const item = await getDriveItem(db, id).catch(() => null);
		if (!item) continue;
		const outcome = await indexDriveFile(env, item, settings).catch(() => ({ status: "error" } as DriveTextIndexOutcome));
		if (outcome.status === "indexed") indexed += 1;
		else if (outcome.status === "error") errors += 1;
		else skipped += 1;
	}
	return { indexed, skipped, errors, pending: await driveTextPendingCount(env) };
}

/** Admin reindex: force a batch now (all=true clears the index first, then sweeps). */
export async function reindexDriveText(env: CloudflareEnv, options: { all?: boolean; batch?: number } = {}) {
	if (options.all) await purgeDriveTextIndex(env.DB);
	const settings = await getDriveTextSettings(env.DB);
	return runDriveTextIndexSweep(env, options.batch ?? Math.max(settings.sweepBatch, 100));
}

export async function driveTextStatus(env: CloudflareEnv) {
	const [settings, counts, pending] = await Promise.all([
		getDriveTextSettings(env.DB),
		driveTextIndexStatus(env.DB),
		driveTextPendingCount(env).catch(() => 0),
	]);
	return { settings, ...counts, pending, ocrConfigured: ocrProfileConfigured(env) };
}

/**
 * Content search for one user. Candidates come from the folded-text
 * prefilter; every candidate is then gated on the live Drive role (owner
 * or any share on the item/ancestors, trashed excluded) and on the indexed
 * revision still being current — a stale hit is dropped and reindexing is
 * kicked off in the background.
 */
export async function searchDriveContent(env: CloudflareEnv, user: SessionUser, query: string, limit = 20): Promise<DriveTextHit[]> {
	if (!user.driveEnabled) return [];
	const settings = await getDriveTextSettings(env.DB).catch(() => null);
	if (!settings?.enabled) return [];
	const terms = tokenize(query).filter((term) => term.length >= 2);
	if (!terms.length) return [];
	const rows = await findDriveTextCandidates(env.DB, terms, 1000).catch(() => []);
	if (!rows.length) return [];
	const ranked = rankDriveTextHits(query, rows.map((row) => ({ ...row, textNorm: row.text_norm })));
	const db = getDb(env);
	const hits: DriveTextHit[] = [];
	for (const row of ranked) {
		if (hits.length >= Math.min(Math.max(limit, 1), 50)) break;
		const item = await getDriveItem(db, row.item_id).catch(() => null);
		if (!item || item.kind !== "file" || item.trashedAt || item.uploadId) continue;
		if (item.revision !== row.revision || item.size !== row.size) {
			void indexDriveFile(env, item, settings).catch(() => undefined);
			continue;
		}
		const role = await getDriveRole(db, user.id, item).catch(() => null);
		if (!role) continue;
		if (await isQuarantined(env, item.id).catch(() => true)) continue;
		hits.push({
			itemId: item.id,
			name: item.name,
			contentType: item.contentType,
			ownerId: item.ownerId,
			updatedAt: item.updatedAt.toISOString(),
			source: row.source,
			snippet: makeSnippet(row.text, query),
			score: row.score,
		});
	}
	return hits;
}

/** Snippets for a set of item ids (Drive listing search merge). */
export async function driveContentSnippets(env: CloudflareEnv, user: SessionUser, query: string, limit = 50): Promise<Map<string, string>> {
	const hits = await searchDriveContent(env, user, query, limit).catch(() => []);
	return new Map(hits.map((hit): [string, string] => [hit.itemId, hit.snippet]));
}

export { getDriveTextRow };
