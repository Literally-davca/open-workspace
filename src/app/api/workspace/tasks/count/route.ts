import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import { ensureTaskTables } from "@/lib/workspace/planner-server";

/**
 * Active-task count for the side-panel rail badge. The badge refetches on
 * every navigation; it used to download the full tasks payload (up to 1000
 * tasks plus plans/lists, ~25 sequential queries) just to count incomplete
 * rows. This is the same visibility rule as GET /api/workspace/tasks, as a
 * single COUNT.
 */
export async function GET(request: Request) {
	const env = getEnv();
	if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) {
		return NextResponse.json({ error: "Tasks module is disabled" }, { status: 403 });
	}
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	await ensureTaskTables(env.DB);
	const row = await env.DB
		.prepare(
			`SELECT COUNT(*) AS n
			 FROM ep_tasks t
			 LEFT JOIN ep_task_planner p ON p.task_id = t.id
			 WHERE t.completed = 0
			   AND (t.user_id = ? OR t.assignee_id = ?
			        OR p.plan_id IN (SELECT plan_id FROM ep_task_plan_members WHERE user_id = ?))`,
		)
		.bind(user.id, user.id, user.id)
		.first<{ n: number }>();
	return NextResponse.json(
		{ active: Number(row?.n ?? 0) },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
