import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/http/request";
import { NO_STORE, checkMutationOrigin, requireGuardAdmin } from "@/lib/guard/http";
import { getGuardIncident, resolveGuardIncident } from "@/lib/guard/store";

type Context = { params: Promise<{ id: string }> };

/** Admin: resolve or reopen an incident, with an optional note. */
export async function PATCH(request: Request, context: Context) {
	const auth = await requireGuardAdmin(request);
	if (auth.error) return auth.error;
	const originError = checkMutationOrigin(request);
	if (originError) return originError;
	const { id } = await context.params;
	let body: { status?: unknown; note?: unknown };
	try {
		body = await readJsonBody(request, 16 * 1024);
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const status = body.status === "open" ? "open" : "resolved";
	const note = typeof body.note === "string" ? body.note.slice(0, 1000) : "";
	const updated = await resolveGuardIncident(auth.env.DB, id, {
		status,
		resolvedBy: auth.user!.id,
		note,
		now: Date.now(),
	});
	if (!updated) return NextResponse.json({ error: "Incident not found" }, { status: 404 });
	return NextResponse.json({ incident: await getGuardIncident(auth.env.DB, id) }, NO_STORE);
}
