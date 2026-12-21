import { runAccountRetention } from "@/lib/accounts/deletion";
import { runAppJobs } from "@/lib/apps/registers";
import { runAgentMaintenance } from "@/lib/agent/maintenance";
import { purgeExpiredAuthRows } from "@/lib/auth/purge";
import { runScheduledDatabaseBackup } from "@/lib/backups/runner";
import { runDavChangeRetention } from "@/lib/dav/changes";
import { runDeliverabilityDaily } from "@/lib/deliverability/daily";
import { runDomainDeletions } from "@/lib/domains/deletion";
import { sweepImportJobs } from "@/lib/import/jobs";
import { installNewPlugins, runPluginCron } from "@/lib/plugins/host";
import { refreshReleasesIfDue } from "@/lib/plugins/releases";
import { syncPluginList } from "@/lib/plugins/sync";
import { isEmailAppOn } from "@/lib/apps/mail-app";
import { runMailPolling } from "@/lib/mail-connectors/poll";
import type { ScheduledJob } from "./jobs-types";
import { refreshPlannerStatistics } from "./planner-statistics";
import { runAutomateSweep } from "@/lib/automate/service";
import { purgeAuditLogs } from "@/lib/audit/audit-log";
import { pruneShareLinkAttempts } from "@/lib/drive/share-links";
import { runMemoryExtractionSweep } from "@/lib/agent/memory/producers";
import { runSignSweep } from "@/lib/sign/reminders";
import { runDriveTextIndexSweep } from "@/lib/drive-search/service";
import { runDashboardReports } from "@/lib/dashboards/reports";

/*
 * The recurring jobs of every runtime: the Worker cron triggers (worker.ts), the self-hosted scheduler
 * (server/runtime/scheduler.ts) and the Vercel cron routes. Add a new job here and all three run it.
 * The self-hosted server is a plain Node bundle, so nothing imported here may import `next/server` or
 * `next/headers`; such a job gets its own file (auto-update-job.ts).
 */

/** Every five minutes on Workers and Vercel; every minute when self-hosted, except where marked. */
export function frequentJobs(env: CloudflareEnv, now: Date): ScheduledJob[] {
	return [
		{ name: "Agent maintenance", run: () => runAgentMaintenance(env) },
		{ name: "Scheduled domain removals", run: () => runDomainDeletions(env, now) },
		// Each run fetches a bounded slice; the cadence is what keeps the mailbox from being hammered.
		{ name: "Mail polling", run: async () => { if (await isEmailAppOn(env)) await runMailPolling(env); }, everyFiveMinutes: true },
		{ name: "Import job sweep", run: () => sweepImportJobs(env, now) },
		// Takes a small slice per run (one collection, 90 rows), so it runs on every tick.
		{ name: "DAV change retention", run: () => runDavChangeRetention(env, now) },
		// What each app does on a timer (Email, Calendar, Contacts, Drive): only apps that are built and on.
		{ name: "App jobs", run: () => runAppJobs(env, now, "frequent") },
		{ name: "App jobs (every five minutes)", run: () => runAppJobs(env, now, "spaced"), everyFiveMinutes: true },
		{ name: "Plugin jobs", run: () => runPluginCron(env, now, "frequent") },
		{ name: "Plugin list sync", run: () => syncPluginList(env, now) },
		// OpenAutomate: due schedule slots, new Drive files, expired approvals (dedupe keys make ticks idempotent).
		{ name: "OpenAutomate sweep", run: () => runAutomateSweep(env, now) },
		// AI memory producers: opt-in mail/document extraction in small batches (consent + policy gated).
		{ name: "AI memory extraction", run: () => runMemoryExtractionSweep(env), everyFiveMinutes: true },
		// OpenSign: expire overdue requests, automatic reminders, finalize retries (module-gated inside).
		{ name: "OpenSign sweep", run: () => runSignSweep(env, now), everyFiveMinutes: true },
		// Drive full-text index: one bounded batch of new/changed files per tick.
		{ name: "Drive full-text indexing", run: () => runDriveTextIndexSweep(env), everyFiveMinutes: true },
		// OpenDashboards: opt-in per-user e-mail reports whose slot has passed (module-gated inside).
		{ name: "OpenDashboards reports", run: () => runDashboardReports(env, now), everyFiveMinutes: true },
	];
}

/** Once a day at 02:00 UTC. */
export function dailyJobs(env: CloudflareEnv, now: Date): ScheduledJob[] {
	return [
		{ name: "Scheduled backup", run: () => runScheduledDatabaseBackup(env, now) },
		{ name: "Account retention", run: () => runAccountRetention(env, now) },
		{ name: "Expired auth row purge", run: () => purgeExpiredAuthRows(env, now) },
		{ name: "Audit log retention", run: async () => { await purgeAuditLogs(env, now); await pruneShareLinkAttempts(env, now); } },
		{ name: "Deliverability daily job", run: () => runDeliverabilityDaily(env, now) },
		{ name: "Query planner statistics", run: () => refreshPlannerStatistics(env) },
		{ name: "Plugin installation", run: () => installNewPlugins(env) },
		{ name: "Plugin release check", run: () => refreshReleasesIfDue(env, now) },
		{ name: "App daily jobs", run: () => runAppJobs(env, now, "daily") },
		{ name: "Daily plugin jobs", run: () => runPluginCron(env, now, "daily") },
	];
}

/** Runs one job, logging instead of throwing, so one failure never stops the others. False when it failed. */
export async function runScheduledJob(job: ScheduledJob): Promise<boolean> {
	try {
		await job.run();
		return true;
	} catch (error) {
		console.error(`${job.name} failed`, error);
		return false;
	}
}
