import { z } from "zod";
import type { ToolEntry } from "@mailflare/plugin-sdk";
import { listFlowsForUser, getFlowRow, listSharedViewerIds, serializeFlow } from "@/lib/automate/store";
import { listGuardIncidents, listGuardRules } from "@/lib/guard/store";
import { listAddonViews, listInstallViews } from "@/lib/market/service";
import { countMindNodes, mindDisplayName, parseMindDoc, type MindNode } from "@/lib/mind/model";
import { ensureMindTables } from "@/lib/mind/tables";
import { slugifySiteTitle } from "@/lib/sites/blocks";
import {
	createSite,
	getSiteById,
	getSiteRole,
	listSitePages,
	listSitesForUser,
	publishSite,
	slugTaken,
} from "@/lib/sites/store";
import { countVaultItems, lastVaultSnapshotAt, listActiveHolds, listExports, listStoredPolicies } from "@/lib/vault/store";
import { getEnabledModulesMap, isWorkspaceModuleEnabled, type WorkspaceModuleId } from "@/lib/workspace/modules";
import type { ToolRunContext } from "./types";

/*
 * Assistant/MCP tools for the newer modules (OpenSites, OpenMind,
 * OpenMarket, OpenAutomate incl. App Script, and the admin-only OpenGuard
 * / OpenVault). Same contract as workspace-tools.ts: a module that is off
 * contributes no tools, every call re-checks the module, rows are scoped
 * to the signed-in user, and Guard/Vault additionally require an admin
 * (they are Admin settings, never apps). Reads only, except creating a
 * site draft and publishing a site — publishing from chat is a proposal
 * the user approves (confirmInChat), like deleting a note. Market tokens
 * are never exposed: installs are reported without token material, and
 * Guard findings / Vault item content stay out of tool results (counts
 * and metadata only).
 */

const id = z.string().min(1).max(191);
const READ = "mcp:workspace-read";
const WRITE = "mcp:workspace-write";

type Db = CloudflareEnv["DB"];

async function requireModule(context: ToolRunContext, moduleId: WorkspaceModuleId): Promise<Db> {
	if (!(await isWorkspaceModuleEnabled(context.env.DB, moduleId))) {
		throw new Error(`The ${moduleId} module is disabled`);
	}
	return context.env.DB;
}

async function requireAdminModule(context: ToolRunContext, moduleId: WorkspaceModuleId): Promise<Db> {
	if (context.user.role !== "admin") throw new Error("This tool is for administrators only");
	return requireModule(context, moduleId);
}

const adminOnly = (user: { id: string }) => (user as { role?: string }).role === "admin";

/* ------------------------------------------------------------------ sites */

const siteOut = (site: Awaited<ReturnType<typeof listSitesForUser>>[number]) => ({
	id: site.id,
	title: site.title,
	slug: site.slug,
	description: site.description,
	visibility: site.visibility,
	published: Boolean(site.publishedVersionId),
	role: site.role,
	hasCustomCss: Boolean(site.customCss),
	updatedAt: site.updatedAt,
	url: `/sites/${site.id}`,
	publicPath: `/s/${site.slug}`,
});

const sitesTools: ToolEntry[] = [
	{
		name: "list_sites",
		description: "List the user's OpenSites websites (owned or shared with them): title, slug, visibility, published state and role.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireModule(context, "sites");
			return { sites: (await listSitesForUser(db, context.user.id)).map(siteOut) };
		},
	},
	{
		name: "get_site",
		description: "Read one OpenSites website the user can access: settings plus every page with its blocks (custom HTML/CSS reported by presence and length, not dumped whole).",
		inputSchema: z.object({ siteId: id }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { siteId: string }) => {
			const db = await requireModule(context, "sites");
			const site = await getSiteById(db, input.siteId);
			const role = site ? await getSiteRole(db, site, context.user.id) : null;
			if (!site || !role) throw new Error("Site not found");
			const pages = await listSitePages(db, site.id);
			return {
				site: { ...siteOut({ ...site, role }), customCss: site.customCss },
				pages: pages.map((page) => ({
					id: page.id,
					path: page.path,
					title: page.title,
					blocks: page.blocks.map((block) =>
						block.type === "html"
							? { id: block.id, type: block.type, htmlChars: block.html.length }
							: block,
					),
					htmlSourceChars: page.html.length,
					css: page.css,
				})),
			};
		},
	},
	{
		name: "create_site",
		description: "Create a new OpenSites website draft (internal, unpublished) owned by the user. Slug is derived from the title unless given.",
		inputSchema: z.object({
			title: z.string().trim().min(1).max(200),
			slug: z.string().trim().min(3).max(63).optional(),
		}),
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { title: string; slug?: string }) => {
			const db = await requireModule(context, "sites");
			const slug = input.slug?.toLowerCase() ?? slugifySiteTitle(input.title);
			if (!slug) throw new Error("Could not derive a valid slug from the title; pass one explicitly");
			if (await slugTaken(db, slug)) throw new Error("That slug is already taken");
			const site = await createSite(db, { ownerId: context.user.id, slug, title: input.title });
			return { site: siteOut({ ...site, role: "owner" as const }) };
		},
	},
	{
		name: "publish_site",
		description: "Publish the current draft of an OpenSites website (owner/editor). In chat this only proposes publishing; the user must approve it.",
		inputSchema: z.object({ siteId: id }),
		confirmInChat: true,
		mcp: { scope: WRITE },
		run: async (context: ToolRunContext, input: { siteId: string }) => {
			const db = await requireModule(context, "sites");
			const site = await getSiteById(db, input.siteId);
			const role = site ? await getSiteRole(db, site, context.user.id) : null;
			if (!site || (role !== "owner" && role !== "editor")) throw new Error("Site not found or not editable");
			if (context.origin === "chat") {
				return {
					action: "publish_site",
					status: "pending_approval",
					input,
					changes: { site: site.title, slug: site.slug, visibility: site.visibility },
				};
			}
			const version = await publishSite(db, site, context.user.id);
			return { published: true, versionNo: version.versionNo, publicPath: `/s/${site.slug}` };
		},
	},
];

/* ------------------------------------------------------------------- mind */

function mindOutline(node: MindNode, depth: number, lines: string[]): void {
	if (lines.length >= 300) return;
	lines.push(`${"  ".repeat(depth)}- ${node.text.slice(0, 200)}`);
	for (const child of node.children) mindOutline(child, depth + 1, lines);
}

const mindTools: ToolEntry[] = [
	{
		name: "list_mind_maps",
		description: "List the user's OpenMind mind maps (.openmind files in their Drive).",
		inputSchema: z.object({ query: z.string().trim().max(200).optional() }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { query?: string }) => {
			const db = await requireModule(context, "mind");
			const { results } = await db
				.prepare(
					`SELECT id, name, updated_at FROM drive_items
					 WHERE owner_id = ? AND kind = 'file' AND trashed_at IS NULL
					   AND (LOWER(name) LIKE '%.openmind' OR content_type LIKE '%openmind%')
					 ORDER BY updated_at DESC LIMIT 100`,
				)
				.bind(context.user.id)
				.all<{ id: string; name: string; updated_at: number }>()
				.catch(() => ({ results: [] as Array<{ id: string; name: string; updated_at: number }> }));
			const query = input.query?.toLowerCase();
			return {
				maps: (results ?? [])
					.filter((row) => !query || row.name.toLowerCase().includes(query))
					.map((row) => ({
						id: row.id,
						title: mindDisplayName(row.name),
						updatedAt: Number(row.updated_at),
						url: `/mind/${row.id}`,
					})),
			};
		},
	},
	{
		name: "get_mind_map",
		description: "Read one of the user's OpenMind maps as an indented outline (node texts only).",
		inputSchema: z.object({ mapId: id }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { mapId: string }) => {
			const db = await requireModule(context, "mind");
			const file = await db
				.prepare(
					`SELECT id, name FROM drive_items
					 WHERE id = ? AND owner_id = ? AND kind = 'file' AND trashed_at IS NULL LIMIT 1`,
				)
				.bind(input.mapId, context.user.id)
				.first<{ id: string; name: string }>()
				.catch(() => null);
			if (!file) throw new Error("Mind map not found");
			await ensureMindTables(db);
			const row = await db
				.prepare(`SELECT doc FROM ep_mind_maps WHERE file_id = ? LIMIT 1`)
				.bind(file.id)
				.first<{ doc: string }>();
			const doc = row ? parseMindDoc(row.doc) : null;
			if (!doc) {
				return { id: file.id, title: mindDisplayName(file.name), outline: null, note: "The map has not been opened yet, so there is no stored outline." };
			}
			const lines: string[] = [];
			mindOutline(doc.root, 0, lines);
			return {
				id: file.id,
				title: doc.title || mindDisplayName(file.name),
				nodeCount: countMindNodes(doc.root),
				outline: lines.join("\n").slice(0, 12_000),
			};
		},
	},
];

/* ----------------------------------------------------------------- market */

const marketTools: ToolEntry[] = [
	{
		name: "list_market_addons",
		description: "List the OpenMarket catalog and which add-ons are installed/enabled. Never includes API tokens; installing and token management stay in the OpenMarket UI (admin, with step-up for write scopes).",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			await requireModule(context, "market");
			const [addons, installs] = await Promise.all([
				listAddonViews(context.env),
				listInstallViews(context.env),
			]);
			const installByAddon = new Map(installs.map((install) => [install.addonId, install]));
			return {
				addons: addons.map((addon) => ({
					id: addon.id,
					name: addon.name.en,
					description: addon.description.en,
					source: addon.source,
					status: addon.status,
					version: addon.version,
					vendor: addon.vendor,
					scopes: addon.scopes,
					installed: installByAddon.has(addon.id),
					enabled: installByAddon.get(addon.id)?.enabled ?? false,
					grantedScopes: installByAddon.get(addon.id)?.grantedScopes ?? [],
				})),
			};
		},
	},
];

/* --------------------------------------------------------------- automate */

const automateTools: ToolEntry[] = [
	{
		name: "list_automate_flows",
		description: "List the user's OpenAutomate flows (owned or shared read-only): trigger, enabled state, step types including App Script (code) steps. Step parameters and webhook tokens are never included.",
		inputSchema: z.object({}),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireModule(context, "automate");
			const flows = await listFlowsForUser(db, context.user.id);
			return {
				flows: flows.map((flow) => ({
					id: flow.id,
					name: flow.name,
					description: flow.description,
					enabled: flow.enabled,
					triggerType: flow.triggerType,
					owned: flow.ownerId === context.user.id,
					stepTypes: flow.definition?.steps.map((step) => step.type) ?? [],
					hasAppScript: flow.definition?.steps.some((step) => step.type === "code") ?? false,
					lastRunAt: flow.lastRunAt,
					updatedAt: flow.updatedAt,
					url: "/automate",
				})),
			};
		},
	},
	{
		name: "get_automate_flow",
		description: "Read one OpenAutomate flow the user owns or that is shared with them: trigger and step outline (types and names, no parameter values, no App Script source, no webhook token).",
		inputSchema: z.object({ flowId: id }),
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext, input: { flowId: string }) => {
			const db = await requireModule(context, "automate");
			const row = await getFlowRow(db, input.flowId);
			if (!row) throw new Error("Flow not found");
			const sharedViewerIds = await listSharedViewerIds(db, row.id);
			const owned = row.owner_id === context.user.id;
			if (!owned && !sharedViewerIds.includes(context.user.id)) throw new Error("Flow not found");
			// Redacted for everyone: parameters may hold secrets and App
			// Script source does not belong in a tool result.
			const flow = serializeFlow(row, sharedViewerIds, true);
			return {
				id: flow.id,
				name: flow.name,
				description: flow.description,
				enabled: flow.enabled,
				triggerType: flow.triggerType,
				owned,
				trigger: flow.definition ? { type: flow.definition.trigger.type } : null,
				steps: flow.definition?.steps.map((step) => ({ type: step.type })) ?? [],
				hasAppScript: flow.definition?.steps.some((step) => step.type === "code") ?? false,
				lastRunAt: flow.lastRunAt,
			};
		},
	},
];

/* ------------------------------------------------------------ guard/vault */

const guardTools: ToolEntry[] = [
	{
		name: "guard_overview",
		description: "Admin only: OpenGuard rules and recent incidents (metadata and finding counts only, never the matched content). Rule changes and resolving incidents stay in Admin -> OpenGuard.",
		inputSchema: z.object({}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireAdminModule(context, "guard");
			const [rules, open, recent] = await Promise.all([
				listGuardRules(db),
				listGuardIncidents(db, { status: "open", limit: 500 }),
				listGuardIncidents(db, { limit: 20 }),
			]);
			return {
				rules: rules.map((rule) => ({
					id: rule.id,
					name: rule.name,
					enabled: rule.enabled,
					scope: rule.scope,
					action: rule.action,
					detectors: rule.detectors.map((detector) => detector.kind),
					minCount: rule.minCount,
				})),
				openIncidents: open.length,
				recentIncidents: recent.map((incident) => ({
					id: incident.id,
					ruleName: incident.ruleName,
					scope: incident.scope,
					action: incident.action,
					status: incident.status,
					actorEmail: incident.actorEmail,
					findingCount: incident.findingCount,
					findingTypes: [...new Set(incident.findings.map((finding) => finding.detector))],
					ocrStatus: incident.ocrStatus,
					createdAt: incident.createdAt,
				})),
				url: "/guard",
			};
		},
	},
];

const vaultTools: ToolEntry[] = [
	{
		name: "vault_overview",
		description: "Admin only: OpenVault retention policies, active legal holds and archive counts (metadata only, never archived content). Policy/hold changes and eDiscovery exports stay in Admin -> OpenVault.",
		inputSchema: z.object({}),
		available: adminOnly,
		mcp: { scope: READ, readOnly: true },
		run: async (context: ToolRunContext) => {
			const db = await requireAdminModule(context, "vault");
			const [policies, holds, counts, exportsList, lastSnapshotAt] = await Promise.all([
				listStoredPolicies(db),
				listActiveHolds(db),
				countVaultItems(db),
				listExports(db),
				lastVaultSnapshotAt(db),
			]);
			return {
				policies: policies.map((policy) => ({
					source: policy.source,
					enabled: Boolean(policy.enabled),
					retentionDays: policy.retention_days,
				})),
				activeHolds: holds.map((hold) => ({
					id: hold.id,
					source: hold.source,
					reason: hold.reason,
					createdAt: Number(hold.created_at),
				})),
				archivedItems: counts,
				exportCount: exportsList.length,
				lastSnapshotAt,
				url: "/vault",
			};
		},
	},
];

const BY_MODULE: [WorkspaceModuleId, ToolEntry[]][] = [
	["sites", sitesTools],
	["mind", mindTools],
	["market", marketTools],
	["automate", automateTools],
	["guard", guardTools],
	["vault", vaultTools],
];

/** Tools of the newer modules that are on; merged into the shared registry. */
export async function moduleTools(env: CloudflareEnv): Promise<ToolEntry[]> {
	const enabled = await getEnabledModulesMap(env.DB);
	return BY_MODULE.filter(([moduleId]) => enabled[moduleId]).flatMap(([, tools]) => tools);
}
