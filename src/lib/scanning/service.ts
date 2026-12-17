import { isArchiveName, THOROUGH_ARCHIVE_LIMITS, unpackArchive } from "./archive";
import { clamAvConfig, clamAvDiagnostics, clamAvHints, clamAvPing, clamAvScan, type ClamAvVersion } from "./clamav";
import { heuristicScan } from "./heuristics";
import { getScanSettings, recordScanResult } from "./store";
import type { ScanAction, ScanFinding, ScanLevel, ScanRecord, ScanSettings, ScanSource, ScanVerdict } from "./types";

/**
 * Scanning orchestration. Levels build on each other:
 * - mild: in-process heuristics + local hash blocklist. No external service, negligible load.
 * - medium: mild + ClamAV (clamd sidecar, Compose profile "scanning"). When clamd is not
 *   reachable the scan degrades to mild and says so (degraded=true, visible in admin).
 * - thorough: medium + recursive archive unpacking with hard limits, MalwareBazaar hash
 *   lookup (hash only), and callers additionally scan outbound mail / public uploads.
 *
 * The configured action (quarantine/block/flag) applies to malicious verdicts.
 * Suspicious verdicts are always flagged only — heuristics alone never quarantine a
 * legitimate macro document or installer the user asked for.
 */

export const MAX_SCAN_BYTES = 100 * 1024 * 1024;

const rank: Record<ScanVerdict, number> = { skipped: 0, clean: 1, error: 2, suspicious: 3, malicious: 4 };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function malwareBazaarLookup(env: CloudflareEnv, sha256: string): Promise<{ found: boolean; detail?: string; error?: string }> {
	try {
		const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
		if (env.ABUSECH_AUTH_KEY?.trim()) headers["Auth-Key"] = env.ABUSECH_AUTH_KEY.trim();
		const response = await fetch("https://mb-api.abuse.ch/api/v1/", {
			method: "POST",
			headers,
			body: new URLSearchParams({ query: "get_info", hash: sha256 }),
			signal: AbortSignal.timeout(3_000),
		});
		if (!response.ok) return { found: false, error: `MalwareBazaar answered ${response.status}` };
		const data = await response.json().catch(() => null) as { query_status?: string; data?: { signature?: string; file_type?: string }[] } | null;
		if (data?.query_status === "ok" && data.data?.length) {
			return { found: true, detail: `MalwareBazaar: ${data.data[0].signature ?? "known malware"} (${data.data[0].file_type ?? "unknown type"})` };
		}
		return { found: false };
	} catch (error) {
		return { found: false, error: error instanceof Error ? error.message : "MalwareBazaar unreachable" };
	}
}

type Partial_ = { verdict: ScanVerdict; engine: string; detail: string; degraded: boolean };

async function scanBytesInner(
	env: CloudflareEnv,
	settings: ScanSettings,
	input: { filename: string; contentType?: string; bytes: Uint8Array },
	depth: number,
	budget: { entries: number; total: number },
): Promise<Partial_> {
	const sha256 = await sha256Hex(input.bytes);
	if (settings.hashBlocklist.includes(sha256)) {
		return { verdict: "malicious", engine: "hash-blocklist", detail: "SHA-256 is on the local blocklist.", degraded: false };
	}

	const heuristic = heuristicScan({ filename: input.filename, contentType: input.contentType, bytes: input.bytes, sha256 });
	let best: Partial_ = {
		verdict: heuristic.verdict,
		engine: "heuristics",
		detail: heuristic.reasons.join(" "),
		degraded: false,
	};
	const consider = (candidate: Partial_) => {
		if (rank[candidate.verdict] > rank[best.verdict]) best = candidate;
		else if (candidate.degraded && !best.degraded) best = { ...best, degraded: true, detail: [best.detail, candidate.detail].filter(Boolean).join(" ") };
	};

	if (settings.level === "medium" || settings.level === "thorough") {
		const config = clamAvConfig(env);
		if (!config) {
			consider({ verdict: "error", engine: "clamav", detail: "ClamAV is not configured (CLAMAV_HOST unset); scanned with heuristics only.", degraded: true });
		} else {
			const result = await clamAvScan(config, input.bytes);
			if (result.status === "infected") {
				consider({ verdict: "malicious", engine: "clamav", detail: `ClamAV: ${result.signature}`, degraded: false });
			} else if (result.status === "unavailable") {
				consider({ verdict: "error", engine: "clamav", detail: `ClamAV unavailable (${result.error}); scanned with heuristics only.`, degraded: true });
			}
		}
	}

	if (settings.level === "thorough") {
		if (settings.malwareBazaar && best.verdict !== "malicious") {
			const lookup = await malwareBazaarLookup(env, sha256);
			if (lookup.found) consider({ verdict: "malicious", engine: "malwarebazaar", detail: lookup.detail ?? "Known malware hash.", degraded: false });
			else if (lookup.error) consider({ verdict: "error", engine: "malwarebazaar", detail: lookup.error, degraded: true });
		}
		if (depth < THOROUGH_ARCHIVE_LIMITS.maxDepth && isArchiveName(input.filename)) {
			const unpacked = await unpackArchive(input.filename, input.bytes, THOROUGH_ARCHIVE_LIMITS, budget).catch(() => null);
			if (unpacked) {
				for (const entry of unpacked.entries) {
					const inner = await scanBytesInner(env, settings, { filename: entry.name.split("/").pop() ?? entry.name, bytes: entry.bytes }, depth + 1, budget);
					if (rank[inner.verdict] > rank[best.verdict]) {
						best = { ...inner, detail: `Inside archive, ${entry.name}: ${inner.detail}` };
					}
					if (best.verdict === "malicious") break;
				}
				if (unpacked.truncated && best.verdict === "clean") {
					consider({ verdict: "suspicious", engine: "archive", detail: unpacked.note ?? "Archive was not fully unpacked (limits reached).", degraded: false });
				}
			}
		}
	}

	return best;
}

export async function scanBytes(
	env: CloudflareEnv,
	input: { filename: string; contentType?: string; bytes: Uint8Array },
	settings?: ScanSettings,
): Promise<ScanFinding> {
	const effective = settings ?? await getScanSettings(env);
	const sha256 = await sha256Hex(input.bytes);
	if (effective.level === "off") {
		return { verdict: "skipped", engine: "none", detail: "Scanning is off.", sha256, size: input.bytes.byteLength, level: "off", degraded: false };
	}
	if (input.bytes.byteLength > MAX_SCAN_BYTES) {
		return { verdict: "skipped", engine: "none", detail: `File is larger than the ${MAX_SCAN_BYTES / 1024 / 1024} MB scan limit.`, sha256, size: input.bytes.byteLength, level: effective.level, degraded: true };
	}
	const result = await scanBytesInner(env, effective, input, 0, { entries: 0, total: 0 });
	return { ...result, sha256, size: input.bytes.byteLength, level: effective.level };
}

/** What the caller should do with the object, given the finding and admin settings. */
export function actionForFinding(settings: ScanSettings, finding: ScanFinding): ScanAction | "none" {
	if (finding.verdict === "malicious") return settings.action;
	if (finding.verdict === "suspicious") return "flag";
	return "none";
}

/**
 * Scans and records the result. Returns the record; the caller enforces "block"
 * (reject/delete) because only it knows how the object is stored. Quarantine is
 * enforced at download/open time via isQuarantined().
 */
export async function scanAndRecord(
	env: CloudflareEnv,
	input: { source: ScanSource; sourceId: string | null; ownerId: string | null; filename: string; contentType?: string; bytes: Uint8Array },
): Promise<ScanRecord> {
	const settings = await getScanSettings(env);
	const finding = await scanBytes(env, input, settings);
	const actionTaken = actionForFinding(settings, finding);
	return recordScanResult(env, { source: input.source, sourceId: input.sourceId, ownerId: input.ownerId, filename: input.filename, finding, actionTaken });
}

export type ClamAvStatus = {
	configured: boolean;
	ok: boolean;
	/** Where the app tries to reach clamd (null when CLAMAV_HOST is unset). */
	host: string | null;
	port: number | null;
	version?: string;
	versionInfo?: ClamAvVersion;
	latencyMs?: number;
	/** When this status check ran (epoch ms). */
	checkedAt: number;
	error?: string;
	/** Last successful clamd contact in this app process (resets on app restart). */
	lastOkAt: number | null;
	/** Last clamd error seen by a status check or a scan in this app process. */
	lastError: { message: string; at: number } | null;
	/** Last VERSION reply seen, even if clamd is unreachable right now. */
	lastVersion: ClamAvVersion | null;
	/** Operator checklist for the current failure class; empty when connected. */
	hints: string[];
};

/** Live clamd diagnostics for Admin -> Scanning: PING + VERSION plus last-known state. */
export async function clamAvStatus(env: CloudflareEnv): Promise<ClamAvStatus> {
	const config = clamAvConfig(env);
	if (!config) {
		const error = "CLAMAV_HOST is not set";
		return {
			configured: false, ok: false, host: null, port: null, checkedAt: Date.now(), error,
			...clamAvDiagnostics(), hints: clamAvHints(error, false),
		};
	}
	const ping = await clamAvPing(config);
	return {
		configured: true, host: config.host, port: config.port, ...ping,
		...clamAvDiagnostics(), hints: ping.ok ? [] : clamAvHints(ping.error),
	};
}

export type { ScanLevel };
