/*
 * OpenDashboards persistence. Tables are created lazily with CREATE TABLE IF
 * NOT EXISTS like the other ep_* modules (mirrored by the numbered
 * migrations in all three dialects), so no migration has to land before an
 * admin can switch the module on.
 *
 * - ep_dashboards: one saved dashboard; scope is the dashboard's default
 *   data scope (personal/team/instance — see core.ts for the access model).
 * - ep_dashboard_widgets: widget config (kind + config_json) per dashboard.
 * - ep_dashboard_members: viewer/editor grants (owner is on the dashboard).
 * - ep_dashboard_reports: per-user, per-dashboard e-mail report setting.
 *   A row exists only when the user configured one; enabled=0 (or no row)
 *   means no mail is ever sent. next_run_at is the next UTC slot.
 *
 * Raw SQL with ? placeholders runs on SQLite, PostgreSQL and MySQL through
 * the D1-shaped DB binding. Timestamps are epoch milliseconds (BIGINT).
 */

import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";

export type DashboardsDb = CloudflareEnv["DB"];

export const DASHBOARDS_TABLE_NAMES = [
	"ep_dashboards",
	"ep_dashboard_widgets",
	"ep_dashboard_members",
	"ep_dashboard_reports",
] as const;

export type DashboardRow = {
	id: string;
	owner_id: string;
	name: string;
	description: string;
	scope: string;
	created_at: number;
	updated_at: number;
};

export type WidgetRow = {
	id: string;
	dashboard_id: string;
	kind: string;
	title: string;
	config_json: string;
	sort_order: number;
	created_at: number;
	updated_at: number;
};

export type ReportRow = {
	dashboard_id: string;
	user_id: string;
	enabled: number;
	frequency: string;
	hour_utc: number;
	day: number;
	next_run_at: number | null;
	last_sent_at: number | null;
	created_at: number;
	updated_at: number;
};

export async function ensureDashboardsTables(db: DashboardsDb): Promise<void> {
	await ensureOnce(db, "ep_dashboards", async () => {
		// MySQL TEXT caps at 64 KB; widget config is small, but stay consistent
		// with the other ep_* modules.
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		const statements = [
			`CREATE TABLE IF NOT EXISTS ep_dashboards (
				id VARCHAR(191) PRIMARY KEY,
				owner_id VARCHAR(191) NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				scope VARCHAR(16) NOT NULL DEFAULT 'personal',
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_dashboard_widgets (
				id VARCHAR(191) PRIMARY KEY,
				dashboard_id VARCHAR(191) NOT NULL,
				kind VARCHAR(32) NOT NULL,
				title TEXT NOT NULL DEFAULT '',
				config_json ${json} NOT NULL DEFAULT '{}',
				sort_order INTEGER NOT NULL DEFAULT 0,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL
			)`,
			`CREATE TABLE IF NOT EXISTS ep_dashboard_members (
				dashboard_id VARCHAR(191) NOT NULL,
				user_id VARCHAR(191) NOT NULL,
				role VARCHAR(16) NOT NULL DEFAULT 'viewer',
				created_at BIGINT NOT NULL,
				PRIMARY KEY (dashboard_id, user_id)
			)`,
			`CREATE TABLE IF NOT EXISTS ep_dashboard_reports (
				dashboard_id VARCHAR(191) NOT NULL,
				user_id VARCHAR(191) NOT NULL,
				enabled INTEGER NOT NULL DEFAULT 0,
				frequency VARCHAR(16) NOT NULL DEFAULT 'weekly',
				hour_utc INTEGER NOT NULL DEFAULT 7,
				day INTEGER NOT NULL DEFAULT 1,
				next_run_at BIGINT,
				last_sent_at BIGINT,
				created_at BIGINT NOT NULL,
				updated_at BIGINT NOT NULL,
				PRIMARY KEY (dashboard_id, user_id)
			)`,
		];
		for (const statement of statements) await db.prepare(statement).run();
		// MySQL has no CREATE INDEX IF NOT EXISTS; a duplicate-index error on
		// later boots is expected there and ignored.
		for (const index of [
			"CREATE INDEX ep_dashboards_owner_idx ON ep_dashboards (owner_id, updated_at)",
			"CREATE INDEX ep_dashboard_widgets_dashboard_idx ON ep_dashboard_widgets (dashboard_id, sort_order)",
			"CREATE INDEX ep_dashboard_members_user_idx ON ep_dashboard_members (user_id)",
			"CREATE INDEX ep_dashboard_reports_due_idx ON ep_dashboard_reports (enabled, next_run_at)",
		]) {
			await db.prepare(index).run().catch(() => undefined);
		}
	});
}
