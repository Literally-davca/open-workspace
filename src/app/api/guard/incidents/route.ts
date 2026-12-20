import { NextResponse } from "next/server";
import { NO_STORE, requireGuardAdmin } from "@/lib/guard/http";
import { listGuardIncidents } from "@/lib/guard/store";

const STATUSES = new Set(["open", "quarantined", "resolved"]);

/** Admin: incidents (masked findings only), newest first; ?status= filters. */
export async function GET(request: Request) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const status = new URL(request.url).searchParams.get("status") ?? undefined;
	const incidents = await listGuardIncidents(auth.env.DB, {
		status: status && STATUSES.has(status) ? status : undefined,
	});
	return NextResponse.json({ incidents }, NO_STORE);
}
