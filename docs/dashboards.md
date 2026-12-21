# OpenDashboards

Saved dashboards over data already in the workspace: tasks, calendar,
Drive storage/sharing, form responses, AI usage, OpenTables records and a
whole-instance overview. The module is **off by default**; an admin enables
it in Admin → Plugins / Modules (`dashboards`). With the module off, the UI
and every API route answer as if it did not exist.

## Access model

Dashboards are aimed mainly at administrators (David, 2026-12-21):

- **Instance scope** — whole-instance data and the instance overview
  widget (users, admins, enabled modules, total storage). Only admins can
  create instance dashboards/widgets or read their numbers. Sharing an
  instance dashboard with a non-admin shows them an explained empty
  widget, never instance figures.
- **Personal scope** — the viewer's own data. A personal widget always
  computes over whoever is looking at it, even on a shared dashboard, so
  sharing never exposes the owner's numbers.
- **Team scope** — aggregate counts over the dashboard owner + members.
  Counts only: no titles or other detail.

Signed-in non-admins may keep personal/team dashboards once an admin has
switched the module on. A dashboard the user has no role on answers 404,
like a missing one. Sharing is viewer/editor like OpenTables bases; only
the owner manages members and deletes the dashboard. Sharing never widens
what a widget may read — scope is evaluated per viewer, and a pinned
form/table is only read when the viewer may open that source.

## Widgets

Kinds: `tasks` (open / overdue / completed in period / due in 7 days),
`calendar` (upcoming events per day), `drive` (storage bytes, files,
folders, shared items, by content type), `forms` (responses in period per
form), `ai_usage` (calls, tokens, cost per day/model, from
`ep_ai_usage_detail` — the legacy `ai_usage` table has no user, so only
detail rows are scoped), `tables` (records per accessible table) and
`instance` (admin only). Each widget stores kind + config (scope, chart
`bar|line|pie|stat|table`, day window 1–366, optional pinned form/table
id) in `ep_dashboard_widgets`. A source whose module never ran answers as
an empty, explained widget instead of an error.

Charts render with the existing Sheets chart palette/`pieSlices`
(`src/lib/workspace/sheets-charts.ts`); there is no charting dependency.

## Export and e-mail reports

`GET /api/dashboards/{id}/export?format=csv|pdf` exports the dashboard as
the viewer sees it. PDF is plain text layout via `@cantoo/pdf-lib`;
diacritics are folded for the PDF only (standard Helvetica), CSV and mail
keep the original text.

E-mail reports are an **individual opt-in per user per dashboard**
(`ep_dashboard_reports`): no row or `enabled = 0` means no mail is ever
sent. The user picks daily/weekly/monthly and a UTC hour (weekly: weekday,
monthly: day 1–28). The scheduled sweep (`runDashboardReports` in
`src/lib/scheduled/jobs.ts`, every five minutes on all runtimes) sends due
reports through the system mail seam (`sendSystemEmail`, works with
OpenMail off), computed with that user's access, then advances
`next_run_at`. Turning the setting off, losing dashboard access, disabling
the account or switching the module off all stop reports.

## Assistant

Read-only tools in the shared registry while the module is on:
`dashboards_list`, `dashboards_summarize` (numbers computed with the
signed-in user's access) and `dashboards_suggest_widgets` (instance
suggestions only for admins). The assistant never creates, edits or
shares dashboards and never sends report mail.

## Tables

`ep_dashboards`, `ep_dashboard_widgets`, `ep_dashboard_members`,
`ep_dashboard_reports` — created lazily by the module and mirrored by
migrations `0144_ep_dashboards` (SQLite) / `0068_ep_dashboards`
(PostgreSQL, MySQL). All four are in the backup table lists.
