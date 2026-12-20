import { NextResponse } from "next/server";
import { NO_STORE, requireSignUser } from "@/lib/sign/http";

/** PDFs the caller owns or that are shared with them, for the picker. */
export async function GET(request: Request) {
	const auth = await requireSignUser(request);
	if (auth.error) return auth.error;
	const user = auth.user!;
	const { results } = await auth.env.DB.prepare(
		`SELECT DISTINCT i.id, i.name, i.size, i.updated_at
		 FROM drive_items i
		 LEFT JOIN drive_shares s ON s.item_id = i.id AND s.user_id = ?
		 WHERE i.kind = 'file' AND i.trashed_at IS NULL AND i.upload_id IS NULL
		   AND (i.content_type = 'application/pdf' OR lower(i.name) LIKE '%.pdf')
		   AND (i.owner_id = ? OR s.id IS NOT NULL)
		 ORDER BY i.updated_at DESC LIMIT 200`,
	)
		.bind(user.id, user.id)
		.all<{ id: string; name: string; size: number; updated_at: number }>();
	return NextResponse.json(
		{ files: (results ?? []).map((row) => ({ id: row.id, name: row.name, size: Number(row.size) })) },
		NO_STORE,
	);
}
