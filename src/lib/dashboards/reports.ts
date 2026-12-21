/*
 * OpenDashboards scheduled e-mail reports.
 *
 * A report exists only where a user explicitly turned it on for themselves
 * on one dashboard (ep_dashboard_reports, enabled=1 with a next_run_at).
 * This sweep — registered in lib/scheduled/jobs.ts, so Workers, the
 * self-hosted scheduler and Vercel cron all run it — sends due reports
 * through the system mail seam (sendSystemEmail: the application's own
 * sender, no mailbox needed, works with OpenMail off) and advances
 * next_run_at to the following slot. Nothing here may import next/server:
 * the self-hosted scheduler is a plain Node bundle.
 *
 * The report is computed as the setting's user, so scope rules apply
 * exactly as on screen: a non-admin's report never carries instance data,
 * and losing dashboard access deletes the setting (unshareDashboard), so
 * no mail goes out about a dashboard the user can no longer open. If the
 * module is switched off, the sweep does nothing.
 */

import { dashboardReportText, nextReportRun, type ReportFrequency } from "./core";
import {
	dashboardsModuleEnabled,
	exportDashboardData,
	type DashboardsActor,
} from "./service";
import { ensureDashboardsTables, type ReportRow } from "./store";
import { sendSystemEmail } from "@/lib/email/system-mail";

const escapeHtml = (text: string): string =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Bounded per tick; the sweep runs every few minutes. */
const REPORTS_PER_SWEEP = 50;

export async function runDashboardReports(env: CloudflareEnv, now: Date = new Date()): Promise<number> {
	const db = env.DB;
	if (!(await dashboardsModuleEnabled(db))) return 0;
	await ensureDashboardsTables(db);
	const nowMs = now.getTime();
	const { results } = await db
		.prepare(
			`SELECT * FROM ep_dashboard_reports
			 WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
			 ORDER BY next_run_at ASC LIMIT ?`,
		)
		.bind(nowMs, REPORTS_PER_SWEEP)
		.all<ReportRow>();
	let sent = 0;
	for (const row of results ?? []) {
		try {
			if (await sendOneReport(env, row, nowMs)) sent += 1;
		} catch (error) {
			console.error("OpenDashboards report failed", row.dashboard_id, row.user_id, error);
			// Advance anyway: a permanently failing report must not retry
			// every tick or block the queue behind it.
			await advance(db, row, nowMs, false).catch(() => undefined);
		}
	}
	return sent;
}

async function advance(
	db: CloudflareEnv["DB"],
	row: ReportRow,
	nowMs: number,
	delivered: boolean,
): Promise<void> {
	const next = nextReportRun(
		{
			frequency: (["daily", "weekly", "monthly"].includes(row.frequency)
				? row.frequency
				: "weekly") as ReportFrequency,
			hourUtc: Number(row.hour_utc),
			day: Number(row.day),
		},
		nowMs,
	);
	await db
		.prepare(
			"UPDATE ep_dashboard_reports SET next_run_at = ?, last_sent_at = ?, updated_at = ? WHERE dashboard_id = ? AND user_id = ?",
		)
		.bind(next, delivered ? nowMs : row.last_sent_at, nowMs, row.dashboard_id, row.user_id)
		.run();
}

async function sendOneReport(env: CloudflareEnv, row: ReportRow, nowMs: number): Promise<boolean> {
	const db = env.DB;
	const user = await db
		.prepare("SELECT id, email, name, role FROM users WHERE id = ? AND disabled IS NOT TRUE AND deleted_at IS NULL LIMIT 1")
		.bind(row.user_id)
		.first<{ id: string; email: string; name: string; role: string }>();
	if (!user) {
		// Account gone/disabled: drop the setting instead of retrying forever.
		await db
			.prepare("DELETE FROM ep_dashboard_reports WHERE dashboard_id = ? AND user_id = ?")
			.bind(row.dashboard_id, row.user_id)
			.run();
		return false;
	}
	const actor: DashboardsActor = { id: user.id, email: user.email, name: user.name, role: user.role };
	let exported;
	try {
		exported = await exportDashboardData(db, actor, row.dashboard_id, nowMs);
	} catch {
		// Dashboard deleted or access lost: the setting should not outlive it.
		await db
			.prepare("DELETE FROM ep_dashboard_reports WHERE dashboard_id = ? AND user_id = ?")
			.bind(row.dashboard_id, row.user_id)
			.run();
		return false;
	}
	const text = dashboardReportText(exported.dashboard.name, exported.widgets, exported.data);
	const delivered = await sendSystemEmail(env, {
		to: user.email,
		subject: `OpenDashboards report: ${exported.dashboard.name}`,
		text,
		html: `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap">${escapeHtml(text)}</pre>`,
	});
	await advance(db, row, nowMs, delivered);
	return delivered;
}
