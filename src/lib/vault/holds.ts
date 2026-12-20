/*
 * Legal-hold enforcement. This is the one vault module the rest of the app
 * imports: permanent-deletion paths (Drive items, mail messages) ask here
 * before removing anything, and a matching active hold refuses the delete
 * with a clear VaultHoldError instead of silently skipping or proceeding.
 *
 * When the vault tables do not exist yet (module never switched on), there
 * cannot be a hold, so deletion proceeds as before. Any other database
 * error propagates — failing closed beats deleting held evidence.
 */

import { isMissingTableError } from "@/lib/database-errors";
import { anyHoldMatches, holdMatches, type VaultHoldLike, type VaultSource } from "./core";
import { ensureVaultTables, listActiveHolds, type VaultHoldRow } from "./store";

type Db = CloudflareEnv["DB"];

export class VaultHoldError extends Error {
	readonly heldItemIds: string[];

	constructor(source: VaultSource, heldItemIds: string[]) {
		super(
			`Legal hold: ${heldItemIds.length} ${source} item(s) are under an active OpenVault legal hold and cannot be permanently deleted. An admin must release the hold in OpenVault first.`,
		);
		this.name = "VaultHoldError";
		this.heldItemIds = heldItemIds;
	}
}

export function holdRowToLike(row: VaultHoldRow): VaultHoldLike {
	return {
		userId: row.user_id,
		source: (row.source === "all" || row.source === "mail" || row.source === "drive" || row.source === "chat" || row.source === "ai"
			? row.source
			: "all") as VaultHoldLike["source"],
		itemId: row.item_id,
		releasedAt: row.released_at === null ? null : Number(row.released_at),
	};
}

/** Active holds, or [] when the vault tables were never created. */
export async function activeHoldsOrEmpty(db: Db): Promise<VaultHoldLike[]> {
	try {
		return (await listActiveHolds(db)).map(holdRowToLike);
	} catch (error) {
		if (isMissingTableError(error)) return [];
		throw error;
	}
}

/**
 * True when an active legal hold covers this item. `itemId` may be omitted
 * to ask "is anything of this owner's in this source held?" — then only
 * custodian-wide holds (no specific item) count.
 */
export async function isHeld(
	db: Db,
	source: VaultSource,
	ownerId: string,
	itemId?: string,
): Promise<boolean> {
	const holds = await activeHoldsOrEmpty(db);
	if (itemId !== undefined) return anyHoldMatches(holds, source, ownerId, itemId);
	return holds.some(
		(hold) => hold.itemId === null && holdMatches({ ...hold, itemId: null }, source, ownerId, ""),
	);
}

/** Ids of the given items that an active hold covers. */
export async function heldItemIds(
	db: Db,
	source: VaultSource,
	items: readonly { id: string; ownerId: string }[],
): Promise<Set<string>> {
	if (!items.length) return new Set();
	const holds = await activeHoldsOrEmpty(db);
	if (!holds.length) return new Set();
	const held = new Set<string>();
	for (const item of items) {
		if (anyHoldMatches(holds, source, item.ownerId, item.id)) held.add(item.id);
	}
	return held;
}

/** Throws VaultHoldError when any of the items is held. */
export async function assertNotHeld(
	db: Db,
	source: VaultSource,
	items: readonly { id: string; ownerId: string }[],
): Promise<void> {
	const held = await heldItemIds(db, source, items);
	if (held.size) throw new VaultHoldError(source, [...held]);
}

export { ensureVaultTables };
