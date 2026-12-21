/*
 * OpenDashboards assistant tools, offered through the shared tool registry
 * next to the other workspace modules: list dashboards, summarise one
 * (computed with the signed-in user's access — instance data only for
 * admins, personal widgets over the user's own data) and suggest widgets
 * for a new dashboard. Read-only: the assistant never creates, edits or
 * shares dashboards and never sends report mail. They only exist while the
 * module is on, and every call re-checks the module.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { ToolRunContext } from "@/lib/tools/types";
import { DASHBOARD_SCOPES, suggestWidgets } from "./core";
import {
	actorIsAdmin,
	DashboardsError,
	getDashboardDetail,
	listDashboards,
	type DashboardsActor,
} from "./service";

const READ = "mcp:workspace-read";
const id = z.string().min(1).max(191);

const actorOf = (context: ToolRunContext): DashboardsActor => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
	role: context.user.role,
});

async function requireDashboards(context: ToolRunContext) {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, "dashboards"))) {
		throw new Error("The dashboards module is disabled");
	}
	return context.env.DB;
}

const dashboardsToolEntries: ToolEntry[] = [
	{
		name: "dashboards_list",
		description:
			"List the user's OpenDashboards dashboards (own and shared) with scope, role and widget count. Use this to find a dashboard id before summarising it.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireDashboards(context);
			const dashboards = await listDashboards(db, actorOf(context));
			return {
				dashboards: dashboards.map((dashboard) => ({
					id: dashboard.id,
					name: dashboard.name,
					scope: dashboard.scope,
					role: dashboard.role,
					widgetCount: dashboard.widgetCount,
				})),
			};
		},
	},
	{
		name: "dashboards_summarize",
		description:
			"Summarise one OpenDashboards dashboard: every widget's current numbers, computed with the signed-in user's access (personal widgets show the user's own data, team widgets aggregate counts, instance data only for administrators). Read-only.",
		inputSchema: z.object({ dashboardId: id }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { dashboardId: string }) => {
			const db = await requireDashboards(context);
			try {
				const detail = await getDashboardDetail(db, actorOf(context), input.dashboardId);
				const byId = new Map(detail.data.map((entry) => [entry.widgetId, entry]));
				return {
					dashboard: {
						id: detail.dashboard.id,
						name: detail.dashboard.name,
						scope: detail.dashboard.scope,
						role: detail.dashboard.role,
					},
					widgets: detail.widgets.map((widget) => {
						const data = byId.get(widget.id);
						return {
							kind: widget.kind,
							title: widget.title || widget.kind,
							scope: widget.config.scope,
							days: widget.config.days,
							...(data?.unavailable
								? { unavailable: data.unavailable }
								: {
										stats: Object.fromEntries((data?.stats ?? []).map((stat) => [stat.key, stat.value])),
										series: data?.series ?? [],
										rows: (data?.rows ?? []).slice(0, 10),
									}),
						};
					}),
				};
			} catch (error) {
				if (error instanceof DashboardsError) throw new Error(error.message);
				throw error;
			}
		},
	},
	{
		name: "dashboards_suggest_widgets",
		description:
			"Suggest a starter set of OpenDashboards widgets for a scope (personal, team or instance). Instance suggestions are only returned for administrators. This only proposes; it creates nothing.",
		inputSchema: z.object({ scope: z.enum(DASHBOARD_SCOPES).default("personal") }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { scope: (typeof DASHBOARD_SCOPES)[number] }) => {
			await requireDashboards(context);
			const actor = actorOf(context);
			return {
				scope: input.scope,
				suggestions: suggestWidgets(input.scope, actorIsAdmin(actor)).map((suggestion) => ({
					kind: suggestion.kind,
					scope: suggestion.config.scope,
					chart: suggestion.config.chart,
					days: suggestion.config.days,
				})),
			};
		},
	},
];

/** OpenDashboards tools for the shared registry; empty while the module is off. */
export async function dashboardsTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "dashboards"))) return [];
	return dashboardsToolEntries;
}
