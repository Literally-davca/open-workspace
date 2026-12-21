/*
 * OpenCRM assistant tools, offered through the shared tool registry next to
 * the other workspace modules. Admin-only like the module itself: a
 * non-admin never sees them (`available`), and every call re-checks the
 * module and the role. Reads are direct; the one write — adding an
 * activity/note — is a proposal in chat (`confirmInChat` +
 * `pending_approval`) that only runs after the user approves it. The
 * assistant never sends mail from here: an "email" activity is just a note
 * that one happened / should happen.
 */

import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { ToolRunContext } from "@/lib/tools/types";
import {
	ACTIVITY_ENTITY_TYPES,
	ACTIVITY_KINDS,
	ACTIVITY_LINK_TYPES,
	CRM_ENTITIES,
} from "./core";
import {
	createActivity,
	crmOverview,
	listActivities,
	listEntities,
	searchCrm,
	type CrmActor,
} from "./service";

const READ = "mcp:workspace-read";
const WRITE = "mcp:workspace-write";
const id = z.string().min(1).max(191);

const adminOnly = (user: { id: string }) => (user as { role?: string }).role === "admin";

const actorOf = (context: ToolRunContext): CrmActor => ({
	id: context.user.id,
	email: context.user.email,
	name: context.user.name,
	role: context.user.role,
});

async function requireCrm(context: ToolRunContext) {
	if (context.user.role !== "admin") throw new Error("OpenCRM is for administrators only");
	if (!(await isWorkspaceModuleEnabled(context.env.DB, "crm"))) {
		throw new Error("The crm module is disabled");
	}
	return context.env.DB;
}

const crmToolEntries: ToolEntry[] = [
	{
		name: "crm_overview",
		description: "Admin only: OpenCRM overview — counts of companies/contacts/deals/tickets, pipeline totals per stage and currency, open tickets per priority, tickets coming due and recent activities.",
		inputSchema: z.object({}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireCrm(context);
			return crmOverview(db, actorOf(context));
		},
	},
	{
		name: "crm_search",
		description: "Admin only: search OpenCRM companies, contacts, deals and tickets by free text and/or tag. Use this to find record ids before reading activities or proposing a new activity.",
		inputSchema: z.object({
			query: z.string().trim().max(200).optional(),
			tag: z.string().trim().max(40).optional(),
		}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true, untrusted: true },
		run: async (context: ToolRunContext, input: { query?: string; tag?: string }) => {
			const db = await requireCrm(context);
			return searchCrm(db, actorOf(context), input.query ?? "", input.tag);
		},
	},
	{
		name: "crm_list",
		description: "Admin only: list OpenCRM records of one kind (companies, contacts, deals, tickets), optionally filtered by search text, tag, company/contact, deal stage, ticket status/priority or assignee.",
		inputSchema: z.object({
			entity: z.enum(CRM_ENTITIES),
			query: z.string().trim().max(200).optional(),
			tag: z.string().trim().max(40).optional(),
			companyId: id.optional(),
			contactId: id.optional(),
			stage: z.string().trim().max(24).optional(),
			status: z.string().trim().max(16).optional(),
			priority: z.string().trim().max(16).optional(),
			assigneeId: id.optional(),
			limit: z.number().int().min(1).max(200).default(50),
		}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true, untrusted: true },
		run: async (context: ToolRunContext, input: {
			entity: (typeof CRM_ENTITIES)[number];
			query?: string; tag?: string; companyId?: string; contactId?: string;
			stage?: string; status?: string; priority?: string; assigneeId?: string; limit?: number;
		}) => {
			const db = await requireCrm(context);
			const { items, total } = await listEntities(db, actorOf(context), input.entity, {
				q: input.query, tag: input.tag, companyId: input.companyId, contactId: input.contactId,
				stage: input.stage, status: input.status, priority: input.priority,
				assigneeId: input.assigneeId, limit: input.limit,
			});
			return { entity: input.entity, total, items };
		},
	},
	{
		name: "crm_activities",
		description: "Admin only: read the activity timeline (notes, calls, meetings, linked mail/calendar/tasks) of one OpenCRM record, or the most recent activities overall when no record is given.",
		inputSchema: z.object({
			entityType: z.enum(ACTIVITY_ENTITY_TYPES).optional(),
			entityId: id.optional(),
			limit: z.number().int().min(1).max(200).default(50),
		}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true, untrusted: true },
		run: async (context: ToolRunContext, input: { entityType?: string; entityId?: string; limit?: number }) => {
			const db = await requireCrm(context);
			return { activities: await listActivities(db, actorOf(context), input) };
		},
	},
	{
		name: "crm_add_activity",
		description: "Admin only: add an activity/note to an OpenCRM record (company, contact, deal or ticket). In chat this only proposes the activity; the user must approve it before anything is saved. It never sends mail — kind 'email' only records that an email happened or is planned.",
		inputSchema: z.object({
			entityType: z.enum(ACTIVITY_ENTITY_TYPES),
			entityId: id,
			kind: z.enum(ACTIVITY_KINDS).default("note"),
			title: z.string().trim().min(1).max(300),
			body: z.string().trim().max(10000).optional(),
			linkType: z.enum(ACTIVITY_LINK_TYPES).optional(),
			linkId: id.optional(),
		}),
		available: adminOnly,
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: Record<string, unknown>) => {
			const db = await requireCrm(context);
			if (context.origin === "chat") {
				return {
					action: "crm_add_activity",
					status: "pending_approval",
					input,
					changes: { entityType: input.entityType, kind: input.kind ?? "note", title: input.title },
				};
			}
			const activity = await createActivity(db, actorOf(context), input);
			return { activity, url: "/crm" };
		},
	},
];

/** OpenCRM tools for the shared registry; empty while the module is off. */
export async function crmTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	if (!(await isWorkspaceModuleEnabled(env.DB, "crm"))) return [];
	return crmToolEntries;
}
