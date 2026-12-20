import { NextResponse } from "next/server";
import { NO_STORE, requireVaultAdmin } from "@/lib/vault/http";
import { vaultOverview } from "@/lib/vault/service";
import { lastVaultSnapshotAt, listExports, listHolds } from "@/lib/vault/store";

/** Admin overview: policies, index counts, holds, exports, user list. */
export async function GET(request: Request) {
	const auth = await requireVaultAdmin(request);
	if (auth.error) return auth.error;
	const db = auth.env.DB;
	const [overview, holds, exportsList, lastIndexedAt, users] = await Promise.all([
		vaultOverview(db),
		listHolds(db),
		listExports(db),
		lastVaultSnapshotAt(db),
		db
			.prepare("SELECT id, email, name FROM users ORDER BY email ASC LIMIT 500")
			.all<{ id: string; email: string; name: string }>()
			.then((r) => r.results ?? [])
			.catch(() => []),
	]);
	return NextResponse.json(
		{
			policies: overview.policies,
			counts: overview.counts,
			lastIndexedAt,
			holds: holds.map((hold) => ({
				id: hold.id,
				userId: hold.user_id,
				source: hold.source,
				itemId: hold.item_id,
				reason: hold.reason,
				createdBy: hold.created_by,
				createdAt: Number(hold.created_at),
				releasedBy: hold.released_by,
				releasedAt: hold.released_at === null ? null : Number(hold.released_at),
				releaseReason: hold.release_reason,
			})),
			exports: exportsList.map((row) => ({
				id: row.id,
				createdBy: row.created_by,
				createdAt: Number(row.created_at),
				itemCount: Number(row.item_count),
				manifestHash: row.manifest_hash,
				downloadCount: Number(row.download_count),
			})),
			users,
		},
		NO_STORE,
	);
}
