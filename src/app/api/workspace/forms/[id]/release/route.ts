import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { ensureFormsTables, type ResponseGrade } from "@/lib/workspace/forms";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";

type Params = { params: Promise<{ id: string }> };

/** Releases every graded result of the form to its respondents (owner only). */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) {
		return NextResponse.json({ error: "Forms module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const { id } = await params;
	await ensureFormsTables(env.DB);
	const form = await env.DB
		.prepare(`SELECT owner_id FROM ep_forms WHERE id = ? AND trashed_at IS NULL LIMIT 1`)
		.bind(id)
		.first<{ owner_id: string }>();
	if (!form) return NextResponse.json({ error: "Form not found" }, { status: 404 });
	if (form.owner_id !== user.id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

	const { results } = await env.DB
		.prepare(`SELECT id, grade_json FROM ep_form_responses WHERE form_id = ? AND grade_json IS NOT NULL LIMIT 5000`)
		.bind(id)
		.all<{ id: string; grade_json: string }>();
	const now = Date.now();
	let released = 0;
	let stillPending = 0;
	for (const row of results ?? []) {
		const grade = JSON.parse(row.grade_json) as ResponseGrade;
		if (grade.releasedAt !== null) continue;
		if (grade.pendingManual) stillPending += 1;
		grade.releasedAt = now;
		await env.DB
			.prepare(`UPDATE ep_form_responses SET grade_json = ? WHERE id = ?`)
			.bind(JSON.stringify(grade), row.id)
			.run();
		released += 1;
	}
	return NextResponse.json({ ok: true, released, stillPending });
}
