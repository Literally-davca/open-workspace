export type ScanLevel = "off" | "mild" | "medium" | "thorough";
export type ScanAction = "quarantine" | "block" | "flag";
export type ScanVerdict = "clean" | "suspicious" | "malicious" | "error" | "skipped";
export type ScanSource = "mail-inbound" | "mail-outbound" | "drive-upload" | "drive-rescan" | "public-upload" | "import";

export type ScanSettings = {
	level: ScanLevel;
	action: ScanAction;
	/** Thorough only: look the SHA-256 up in abuse.ch MalwareBazaar (hash only, never the file). */
	malwareBazaar: boolean;
	/** Local SHA-256 blocklist, one hash per line as stored. */
	hashBlocklist: string[];
};

export const DEFAULT_SCAN_SETTINGS: ScanSettings = {
	level: "mild",
	action: "quarantine",
	malwareBazaar: true,
	hashBlocklist: [],
};

export type ScanFinding = {
	verdict: ScanVerdict;
	/** Engine that produced the strongest signal, e.g. "heuristics", "clamav", "malwarebazaar", "hash-blocklist". */
	engine: string;
	detail: string;
	sha256: string;
	size: number;
	level: ScanLevel;
	/** True when the configured level could not fully run (e.g. clamd unreachable) and a lower level was used. */
	degraded: boolean;
};

export type ScanRecord = ScanFinding & {
	id: string;
	source: ScanSource;
	sourceId: string | null;
	ownerId: string | null;
	filename: string;
	actionTaken: ScanAction | "none";
	quarantineState: "none" | "quarantined" | "released" | "deleted";
	createdAt: number;
	releasedAt: number | null;
	releasedBy: string | null;
};
