/*
 * OpenVault core: the pure rules of retention policies, legal holds,
 * retention expiry and export manifests.
 *
 * Nothing here touches the database, so the whole module is unit-tested
 * directly (tests/wave3-vault.test.mjs). The store/service layers apply
 * these rules to stored rows; every check fails closed — an unknown source,
 * a malformed policy or a hold without a reason never lets data through,
 * and a matching legal hold always wins over retention and deletion.
 *
 * Legal note: OpenVault is a preservation/search/export tool for the
 * instance admin. It is not a backup (see docs/vault.md): the index holds
 * metadata snapshots plus capped text content, and Drive file bytes stay
 * in Drive storage.
 */

export type VaultSource = "mail" | "drive" | "chat" | "ai";
export const VAULT_SOURCES: readonly VaultSource[] = ["mail", "drive", "chat", "ai"];

export function isVaultSource(value: unknown): value is VaultSource {
	return value === "mail" || value === "drive" || value === "chat" || value === "ai";
}

/** A hold may cover one source or every source at once. */
export type VaultHoldScope = VaultSource | "all";

/** Text snapshots are capped so one huge message cannot bloat the index. */
export const VAULT_CONTENT_MAX_CHARS = 256 * 1024;
/** One indexing run captures at most this many items per source. */
export const VAULT_INDEX_BATCH = 500;
/** One export carries at most this many items. */
export const VAULT_EXPORT_MAX_ITEMS = 1000;
/** One retention purge deletes at most this many items. */
export const VAULT_PURGE_BATCH = 100;
export const VAULT_MAX_RETENTION_DAYS = 36_500;

export function capContent(text: string): { text: string; truncated: boolean } {
	if (text.length <= VAULT_CONTENT_MAX_CHARS) return { text, truncated: false };
	return { text: text.slice(0, VAULT_CONTENT_MAX_CHARS), truncated: true };
}

/* ------------------------------------------------------------------ */
/* Retention policies                                                  */
/* ------------------------------------------------------------------ */

export type VaultPolicy = {
	source: VaultSource;
	/** Whether the source is captured into the vault index at all. */
	enabled: boolean;
	/** Days after item creation when it becomes a purge candidate; null = keep forever. */
	retentionDays: number | null;
};

/**
 * Defaults before an admin touches anything: mail, Drive and chat are
 * captured and kept forever; AI conversations are NOT captured until an
 * admin explicitly enables them (David's wave-3 decision).
 */
export const DEFAULT_VAULT_POLICIES: readonly VaultPolicy[] = [
	{ source: "mail", enabled: true, retentionDays: null },
	{ source: "drive", enabled: true, retentionDays: null },
	{ source: "chat", enabled: true, retentionDays: null },
	{ source: "ai", enabled: false, retentionDays: null },
];

export function defaultPolicy(source: VaultSource): VaultPolicy {
	return DEFAULT_VAULT_POLICIES.find((policy) => policy.source === source) ?? { source, enabled: false, retentionDays: null };
}

/** Merges stored rows over the defaults; unknown sources are dropped. */
export function mergePolicies(stored: readonly Partial<VaultPolicy>[]): VaultPolicy[] {
	return VAULT_SOURCES.map((source) => {
		const row = stored.find((candidate) => candidate.source === source);
		if (!row) return { ...defaultPolicy(source) };
		return {
			source,
			enabled: row.enabled === true,
			retentionDays: validRetentionDays(row.retentionDays) ? (row.retentionDays as number) : null,
		};
	});
}

export function validRetentionDays(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= VAULT_MAX_RETENTION_DAYS;
}

export type PolicyInputResult = { ok: true; policy: VaultPolicy } | { ok: false; error: string };

export function validatePolicyInput(input: unknown): PolicyInputResult {
	if (!input || typeof input !== "object") return { ok: false, error: "Policy must be an object" };
	const raw = input as Record<string, unknown>;
	if (!isVaultSource(raw.source)) return { ok: false, error: "Unknown vault source" };
	if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
	const retentionDays = raw.retentionDays ?? null;
	if (retentionDays !== null && !validRetentionDays(retentionDays)) {
		return { ok: false, error: `retentionDays must be null or an integer between 1 and ${VAULT_MAX_RETENTION_DAYS}` };
	}
	return { ok: true, policy: { source: raw.source, enabled: raw.enabled, retentionDays } };
}

/* ------------------------------------------------------------------ */
/* Legal holds                                                         */
/* ------------------------------------------------------------------ */

export type VaultHoldLike = {
	/** Custodian the hold covers; null = every user. */
	userId: string | null;
	source: VaultHoldScope;
	/** One specific source item; null = everything in scope. */
	itemId: string | null;
	/** Epoch ms when released; null while the hold is active. */
	releasedAt: number | null;
};

/**
 * True when an active hold covers one item. A hold matches when the
 * custodian, the source and the item all line up, where null / "all" on
 * the hold side means "everything". Released holds never match.
 */
export function holdMatches(
	hold: VaultHoldLike,
	source: VaultSource,
	ownerId: string,
	itemId: string,
): boolean {
	if (hold.releasedAt !== null && hold.releasedAt !== undefined) return false;
	if (hold.userId !== null && hold.userId !== ownerId) return false;
	if (hold.source !== "all" && hold.source !== source) return false;
	if (hold.itemId !== null && hold.itemId !== itemId) return false;
	return true;
}

export function anyHoldMatches(
	holds: readonly VaultHoldLike[],
	source: VaultSource,
	ownerId: string,
	itemId: string,
): boolean {
	return holds.some((hold) => holdMatches(hold, source, ownerId, itemId));
}

export type HoldInput = {
	userId: string | null;
	source: VaultHoldScope;
	itemId: string | null;
	reason: string;
};

export type HoldInputResult = { ok: true; hold: HoldInput } | { ok: false; error: string };

function optionalId(value: unknown): string | null | undefined {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length >= 1 && trimmed.length <= 191 ? trimmed : undefined;
}

export function validateHoldInput(input: unknown): HoldInputResult {
	if (!input || typeof input !== "object") return { ok: false, error: "Hold must be an object" };
	const raw = input as Record<string, unknown>;
	const source = raw.source ?? "all";
	if (source !== "all" && !isVaultSource(source)) return { ok: false, error: "Unknown vault source" };
	const userId = optionalId(raw.userId);
	if (userId === undefined) return { ok: false, error: "Invalid userId" };
	const itemId = optionalId(raw.itemId);
	if (itemId === undefined) return { ok: false, error: "Invalid itemId" };
	if (itemId !== null && source === "all") {
		return { ok: false, error: "A hold on one item must name its source" };
	}
	const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
	if (reason.length < 3 || reason.length > 1000) {
		return { ok: false, error: "A legal hold needs a reason (3–1000 characters)" };
	}
	return { ok: true, hold: { userId, source: source as VaultHoldScope, itemId, reason } };
}

/* ------------------------------------------------------------------ */
/* Retention expiry                                                    */
/* ------------------------------------------------------------------ */

export type VaultItemLike = {
	source: VaultSource;
	ownerId: string;
	sourceItemId: string;
	/** Epoch ms when the underlying item was created. */
	itemCreatedAt: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Epoch ms before which items of this policy expire; null = never. */
export function expiryCutoff(policy: VaultPolicy, now: number): number | null {
	if (!policy.enabled || policy.retentionDays === null) return null;
	return now - policy.retentionDays * DAY_MS;
}

export function isExpired(item: VaultItemLike, policy: VaultPolicy, now: number): boolean {
	const cutoff = expiryCutoff(policy, now);
	return cutoff !== null && item.itemCreatedAt < cutoff;
}

/**
 * Dry-run retention evaluation: items past their policy's retention,
 * minus everything under an active legal hold. A hold always wins —
 * held items are never purge candidates, whatever the policy says.
 */
export function retentionCandidates<T extends VaultItemLike>(
	items: readonly T[],
	policies: readonly VaultPolicy[],
	holds: readonly VaultHoldLike[],
	now: number,
): T[] {
	const bySource = new Map(policies.map((policy) => [policy.source, policy]));
	return items.filter((item) => {
		const policy = bySource.get(item.source);
		if (!policy || !isExpired(item, policy, now)) return false;
		return !anyHoldMatches(holds, item.source, item.ownerId, item.sourceItemId);
	});
}

/* ------------------------------------------------------------------ */
/* Export manifest + hash chain                                        */
/* ------------------------------------------------------------------ */

export async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type ManifestItem = {
	source: VaultSource;
	sourceItemId: string;
	ownerId: string;
	title: string;
	participants: string;
	itemCreatedAt: number;
	contentHash: string;
	content: string;
	metadata: Record<string, unknown>;
};

/** Canonical string an item's content hash is computed over. */
export function canonicalItemContent(item: Omit<ManifestItem, "contentHash">): string {
	return JSON.stringify([
		item.source,
		item.sourceItemId,
		item.ownerId,
		item.title,
		item.participants,
		item.itemCreatedAt,
		item.content,
	]);
}

export function computeItemHash(item: Omit<ManifestItem, "contentHash">): Promise<string> {
	return sha256Hex(`ow-vault-item:${canonicalItemContent(item)}`);
}

export type ManifestEntry = ManifestItem & { chainHash: string };

export type VaultManifest = {
	kind: "open-workspace-vault-export";
	version: 1;
	exportId: string;
	createdAt: number;
	createdBy: string;
	criteria: Record<string, unknown>;
	itemCount: number;
	/** Final hash of the chain; recomputing the chain must reproduce it. */
	manifestHash: string;
	items: ManifestEntry[];
};

function compareManifestItems(a: ManifestItem, b: ManifestItem): number {
	if (a.source !== b.source) return a.source < b.source ? -1 : 1;
	if (a.itemCreatedAt !== b.itemCreatedAt) return a.itemCreatedAt - b.itemCreatedAt;
	return a.sourceItemId < b.sourceItemId ? -1 : a.sourceItemId > b.sourceItemId ? 1 : 0;
}

/**
 * Builds the export manifest. Items are sorted deterministically and
 * hash-chained: chainHash[i] = sha256(chainHash[i-1] + item contentHash),
 * seeded from the export id, so removing, reordering or editing any item
 * breaks the final manifestHash.
 */
export async function buildManifest(input: {
	exportId: string;
	createdAt: number;
	createdBy: string;
	criteria: Record<string, unknown>;
	items: readonly ManifestItem[];
}): Promise<VaultManifest> {
	const sorted = [...input.items].sort(compareManifestItems);
	let prev = await sha256Hex(`ow-vault-export:${input.exportId}`);
	const items: ManifestEntry[] = [];
	for (const item of sorted) {
		const chainHash = await sha256Hex(`${prev}:${item.contentHash}`);
		items.push({ ...item, chainHash });
		prev = chainHash;
	}
	return {
		kind: "open-workspace-vault-export",
		version: 1,
		exportId: input.exportId,
		createdAt: input.createdAt,
		createdBy: input.createdBy,
		criteria: input.criteria,
		itemCount: items.length,
		manifestHash: prev,
		items,
	};
}

/** Recomputes every item hash and the chain; false on any tampering. */
export async function verifyManifest(manifest: VaultManifest): Promise<boolean> {
	if (manifest.kind !== "open-workspace-vault-export" || manifest.version !== 1) return false;
	if (manifest.itemCount !== manifest.items.length) return false;
	let prev = await sha256Hex(`ow-vault-export:${manifest.exportId}`);
	for (const entry of manifest.items) {
		if ((await computeItemHash(entry)) !== entry.contentHash) return false;
		const chainHash = await sha256Hex(`${prev}:${entry.contentHash}`);
		if (chainHash !== entry.chainHash) return false;
		prev = chainHash;
	}
	return prev === manifest.manifestHash;
}

/* ------------------------------------------------------------------ */
/* Search criteria                                                     */
/* ------------------------------------------------------------------ */

export type VaultSearchCriteria = {
	query: string;
	source: VaultSource | null;
	ownerId: string | null;
	from: number | null;
	to: number | null;
	limit: number;
};

export function normalizeSearchCriteria(raw: {
	query?: string | null;
	source?: string | null;
	ownerId?: string | null;
	from?: string | null;
	to?: string | null;
	limit?: string | null;
}): VaultSearchCriteria {
	const parseDate = (value: string | null | undefined): number | null => {
		if (!value) return null;
		const asNumber = Number(value);
		if (Number.isFinite(asNumber) && asNumber > 0) return Math.floor(asNumber);
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed : null;
	};
	const limitRaw = Number(raw.limit ?? "");
	return {
		query: (raw.query ?? "").trim().slice(0, 200),
		source: isVaultSource(raw.source) ? raw.source : null,
		ownerId: raw.ownerId?.trim() ? raw.ownerId.trim().slice(0, 191) : null,
		from: parseDate(raw.from),
		to: parseDate(raw.to),
		limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), VAULT_EXPORT_MAX_ITEMS) : 100,
	};
}

/**
 * True when a search carries no criterion at all. An empty search must not
 * silently list the newest indexed items as if they were results (and then
 * offer to export them) — the UI asks for a criterion and the API refuses.
 */
export function isEmptyVaultSearch(criteria: VaultSearchCriteria): boolean {
	return (
		!criteria.query &&
		criteria.source === null &&
		criteria.ownerId === null &&
		criteria.from === null &&
		criteria.to === null
	);
}
