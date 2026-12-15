import { newId } from "@/lib/ids";
import { DEFAULT_SCAN_SETTINGS, type ScanAction, type ScanFinding, type ScanLevel, type ScanRecord, type ScanSettings, type ScanSource } from "./types";

/**
 * Scan settings and results in ep_* tables created on first use, same pattern as
 * ep_tasks / ep_drive_encryption_settings: no migration needed, DDL is valid on
 * SQLite, Postgres and MySQL (VARCHAR keys, BIGINT timestamps, nullable TEXT).
 */

let ensured: Promise<void> | null = null;

export function ensureScanTables(db: D1Database): Promise<void> {
	ensured ??= (async () => {
		await db.prepare(`CREATE TABLE IF NOT EXISTS ep_scan_settings (
			id VARCHAR(64) PRIMARY KEY,
			level VARCHAR(16) NOT NULL DEFAULT 'mild',
			action VARCHAR(16) NOT NULL DEFAULT 'quarantine',
			malware_bazaar INTEGER NOT NULL DEFAULT 1,
			hash_blocklist TEXT,
			updated_at BIGINT NOT NULL DEFAULT 0
		)`).run();
		await db.prepare(`CREATE TABLE IF NOT EXISTS ep_scan_results (
			id VARCHAR(64) PRIMARY KEY,
			source VARCHAR(32) NOT NULL,
			source_id VARCHAR(191),
			owner_id VARCHAR(191),
			filename VARCHAR(512) NOT NULL,
			sha256 VARCHAR(64) NOT NULL,
			size BIGINT NOT NULL DEFAULT 0,
			verdict VARCHAR(16) NOT NULL,
			level VARCHAR(16) NOT NULL,
			engine VARCHAR(64) NOT NULL,
			detail TEXT,
			action_taken VARCHAR(16) NOT NULL DEFAULT 'none',
			quarantine_state VARCHAR(16) NOT NULL DEFAULT 'none',
			created_at BIGINT NOT NULL,
			released_at BIGINT,
			released_by VARCHAR(191)
		)`).run();
		await db.prepare(`CREATE INDEX IF NOT EXISTS ep_scan_results_source_idx ON ep_scan_results (source_id, created_at)`).run().catch(() => undefined);
	})().catch((error) => {
		// Do not cache a failure forever: a transient DB error must not wedge
		// every later check (isQuarantined fails closed while this throws).
		ensured = null;
		throw error;
	});
	return ensured;
}

const LEVELS: ScanLevel[] = ["off", "mild", "medium", "thorough"];
const ACTIONS: ScanAction[] = ["quarantine", "block", "flag"];

export async function getScanSettings(env: CloudflareEnv): Promise<ScanSettings> {
	try {
		await ensureScanTables(env.DB);
		const row = await env.DB.prepare(
			`SELECT level, action, malware_bazaar, hash_blocklist FROM ep_scan_settings WHERE id = 'default' LIMIT 1`,
		).first<{ level: string; action: string; malware_bazaar: number; hash_blocklist: string | null }>();
		if (!row) return { ...DEFAULT_SCAN_SETTINGS };
		return {
			level: LEVELS.includes(row.level as ScanLevel) ? row.level as ScanLevel : DEFAULT_SCAN_SETTINGS.level,
			action: ACTIONS.includes(row.action as ScanAction) ? row.action as ScanAction : DEFAULT_SCAN_SETTINGS.action,
			malwareBazaar: row.malware_bazaar !== 0,
			hashBlocklist: parseHashBlocklist(row.hash_blocklist ?? ""),
		};
	} catch {
		return { ...DEFAULT_SCAN_SETTINGS };
	}
}

export function parseHashBlocklist(text: string): string[] {
	const hashes = text.toLowerCase().split(/[\s,;]+/).map((part) => part.trim()).filter((part) => /^[a-f0-9]{64}$/.test(part));
	return [...new Set(hashes)].slice(0, 10_000);
}

export async function saveScanSettings(env: CloudflareEnv, settings: ScanSettings): Promise<ScanSettings> {
	await ensureScanTables(env.DB);
	const now = Date.now();
	const existing = await env.DB.prepare(`SELECT id FROM ep_scan_settings WHERE id = 'default' LIMIT 1`).first();
	const values = [settings.level, settings.action, settings.malwareBazaar ? 1 : 0, settings.hashBlocklist.join("\n") || null, now];
	if (existing) {
		await env.DB.prepare(`UPDATE ep_scan_settings SET level = ?, action = ?, malware_bazaar = ?, hash_blocklist = ?, updated_at = ? WHERE id = 'default'`).bind(...values).run();
	} else {
		await env.DB.prepare(`INSERT INTO ep_scan_settings (id, level, action, malware_bazaar, hash_blocklist, updated_at) VALUES ('default', ?, ?, ?, ?, ?)`).bind(...values).run();
	}
	return settings;
}

export async function recordScanResult(
	env: CloudflareEnv,
	input: { source: ScanSource; sourceId: string | null; ownerId: string | null; filename: string; finding: ScanFinding; actionTaken: ScanAction | "none" },
): Promise<ScanRecord> {
	await ensureScanTables(env.DB);
	const record: ScanRecord = {
		...input.finding,
		id: newId("scan"),
		source: input.source,
		sourceId: input.sourceId,
		ownerId: input.ownerId,
		filename: input.filename.slice(0, 512),
		actionTaken: input.actionTaken,
		quarantineState: input.actionTaken === "quarantine" ? "quarantined" : "none",
		createdAt: Date.now(),
		releasedAt: null,
		releasedBy: null,
	};
	await env.DB.prepare(
		`INSERT INTO ep_scan_results (id, source, source_id, owner_id, filename, sha256, size, verdict, level, engine, detail, action_taken, quarantine_state, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	).bind(
		record.id, record.source, record.sourceId, record.ownerId, record.filename, record.sha256,
		record.size, record.verdict, record.level, record.engine, record.detail.slice(0, 2000),
		record.actionTaken, record.quarantineState, record.createdAt,
	).run();
	return record;
}

type ResultRow = {
	id: string; source: string; source_id: string | null; owner_id: string | null; filename: string;
	sha256: string; size: number; verdict: string; level: string; engine: string; detail: string | null;
	action_taken: string; quarantine_state: string; created_at: number; released_at: number | null; released_by: string | null;
};

function toRecord(row: ResultRow): ScanRecord {
	return {
		id: row.id,
		source: row.source as ScanSource,
		sourceId: row.source_id,
		ownerId: row.owner_id,
		filename: row.filename,
		sha256: row.sha256,
		size: Number(row.size),
		verdict: row.verdict as ScanRecord["verdict"],
		level: row.level as ScanLevel,
		engine: row.engine,
		detail: row.detail ?? "",
		degraded: false,
		actionTaken: row.action_taken as ScanRecord["actionTaken"],
		quarantineState: row.quarantine_state as ScanRecord["quarantineState"],
		createdAt: Number(row.created_at),
		releasedAt: row.released_at === null ? null : Number(row.released_at),
		releasedBy: row.released_by,
	};
}

export async function listScanResults(env: CloudflareEnv, limit = 100): Promise<ScanRecord[]> {
	await ensureScanTables(env.DB);
	const { results } = await env.DB.prepare(
		`SELECT * FROM ep_scan_results ORDER BY created_at DESC LIMIT ?`,
	).bind(Math.min(Math.max(limit, 1), 500)).all<ResultRow>();
	return (results ?? []).map(toRecord);
}

export async function scanStats(env: CloudflareEnv): Promise<Record<string, number>> {
	await ensureScanTables(env.DB);
	const { results } = await env.DB.prepare(
		`SELECT verdict, quarantine_state, COUNT(*) AS n FROM ep_scan_results GROUP BY verdict, quarantine_state`,
	).all<{ verdict: string; quarantine_state: string; n: number }>();
	const stats: Record<string, number> = { total: 0, clean: 0, suspicious: 0, malicious: 0, error: 0, skipped: 0, quarantined: 0 };
	for (const row of results ?? []) {
		const n = Number(row.n);
		stats.total += n;
		if (row.verdict in stats) stats[row.verdict] += n;
		if (row.quarantine_state === "quarantined") stats.quarantined += n;
	}
	return stats;
}

/**
 * Pure quarantine semantics, exported for tests: a file is quarantined while
 * ANY record for it is still in the quarantined state. A newer clean, flagged
 * or skipped scan never lifts quarantine on its own — only an explicit admin
 * release (which flips the state to 'released') does.
 */
export function isQuarantinedFromRecords(records: readonly { quarantineState: string }[]): boolean {
	return records.some((record) => record.quarantineState === "quarantined");
}

/**
 * Whether a stored object (Drive item id or attachment id) is quarantined.
 * Fail-closed: if the scan tables cannot be read, the object is treated as
 * quarantined (callers answer 403) rather than served unscanned.
 */
export async function isQuarantined(env: CloudflareEnv, sourceId: string): Promise<boolean> {
	try {
		await ensureScanTables(env.DB);
		const row = await env.DB.prepare(
			`SELECT quarantine_state FROM ep_scan_results WHERE source_id = ? AND quarantine_state = 'quarantined' LIMIT 1`,
		).bind(sourceId).first<{ quarantine_state: string }>();
		return row !== null && row !== undefined;
	} catch {
		return true;
	}
}

/**
 * Explicit admin release. Releases every still-quarantined record for the
 * same object, so one release action frees the file even if a rescan added a
 * second quarantined record; released_by/released_at keep the audit trail.
 */
export async function releaseScanResult(env: CloudflareEnv, id: string, releasedBy: string): Promise<boolean> {
	await ensureScanTables(env.DB);
	const row = await env.DB.prepare(
		`SELECT source_id FROM ep_scan_results WHERE id = ? AND quarantine_state = 'quarantined' LIMIT 1`,
	).bind(id).first<{ source_id: string | null }>();
	if (!row) return false;
	const now = Date.now();
	if (row.source_id) {
		await env.DB.prepare(
			`UPDATE ep_scan_results SET quarantine_state = 'released', released_at = ?, released_by = ? WHERE source_id = ? AND quarantine_state = 'quarantined'`,
		).bind(now, releasedBy, row.source_id).run();
	} else {
		await env.DB.prepare(
			`UPDATE ep_scan_results SET quarantine_state = 'released', released_at = ?, released_by = ? WHERE id = ? AND quarantine_state = 'quarantined'`,
		).bind(now, releasedBy, id).run();
	}
	return true;
}

export type DeleteScanResultOutcome = "deleted" | "not-found" | "quarantined";

/**
 * Deleting a scan record must never lift quarantine: a still-quarantined
 * record cannot be deleted at all (release it first, which is audited). The
 * state guard is in the DELETE itself so a concurrent quarantine cannot race.
 */
export async function deleteScanResult(env: CloudflareEnv, id: string): Promise<DeleteScanResultOutcome> {
	await ensureScanTables(env.DB);
	const result = await env.DB.prepare(
		`DELETE FROM ep_scan_results WHERE id = ? AND quarantine_state <> 'quarantined'`,
	).bind(id).run();
	if ((result.meta?.changes ?? 0) > 0) return "deleted";
	const row = await env.DB.prepare(`SELECT quarantine_state FROM ep_scan_results WHERE id = ? LIMIT 1`)
		.bind(id).first<{ quarantine_state: string }>();
	return row ? "quarantined" : "not-found";
}
