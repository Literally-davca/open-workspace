import { NextResponse } from "next/server";
import { purgeAccountNow } from "@/lib/accounts/deletion";
import { requireTeamAdmin } from "../../utils";
import type { AccountRouteParams } from "../types";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { readJsonBody } from "@/lib/http/request";

/**
 * Completes a pending deletion (and its scheduled merge) immediately, without waiting out the
 * 30-day restore window. The body must carry the account's e-mail or name typed by the admin.
 */
export async function POST(request: Request, { params }: AccountRouteParams) {
	const access = await requireTeamAdmin(request);
	if (access.error) return access.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { id } = await params;
	const body = (await readJsonBody(request, 16 * 1024).catch(() => null)) as { confirmation?: unknown } | null;
	const confirmation = typeof body?.confirmation === "string" ? body.confirmation : "";
	const result = await purgeAccountNow(access.env, access.user!, id, confirmation);
	if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
	return NextResponse.json({ ok: true, report: result.report });
}
