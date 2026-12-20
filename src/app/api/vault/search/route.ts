import { NextResponse } from "next/server";
import { anyHoldMatches, isEmptyVaultSearch, normalizeSearchCriteria, type VaultSource } from "@/lib/vault/core";
import { activeHoldsOrEmpty } from "@/lib/vault/holds";
import { NO_STORE, requireVaultAdmin } from "@/lib/vault/http";
import { searchVaultItems, serializeVaultItem } from "@/lib/vault/service";

/** Searches the vault index; each result is flagged when on legal hold. */
export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const params = new URL(request.url).searchParams;
	const criteria = normalizeSearchCriteria({
		query: params.get("q"),
		source: params.get("source"),
		ownerId: params.get("ownerId"),
		from: params.get("from"),
		to: params.get("to"),
		limit: params.get("limit"),
	});
	if (isEmptyVaultSearch(criteria)) {
		// An empty search used to return the newest 100 indexed items as if
		// they matched, ready to export. Require at least one criterion.
		return NextResponse.json(
			{ error: "Enter a search query or choose a source/owner first.", code: "empty_search" },
			{ status: 400, ...NO_STORE },
		);
	}
	const [rows, holds] = await Promise.all([
		searchVaultItems(auth.env.DB, criteria),
		activeHoldsOrEmpty(auth.env.DB),
	]);
	return NextResponse.json(
		{
			items: rows.map((row) =>
				serializeVaultItem(
					row,
					anyHoldMatches(holds, row.source as VaultSource, row.owner_id, row.source_item_id),
				),
			),
		},
		NO_STORE,
	);
}
