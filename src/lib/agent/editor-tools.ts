import { z } from "zod";
import { getDb } from "@/db";
import { getDriveItem, getDriveRole } from "@/lib/drive/access";
import { decryptDriveBytes } from "@/lib/drive/encryption";
import { getHelpArticle, searchHelpArticles } from "@/lib/help/articles";
import { publicFetch } from "@/lib/security/public-fetch";
import { buildHighlightUrl, buildPluginHighlightUrl, buildSettingsUrl, HIGHLIGHT_TARGETS } from "@/lib/ui/highlight-registry";
import { generateAiImageBytes, resolveImageGenerationCapability } from "@/lib/workspace/ai-image";
import { stripNativeFileMetadata } from "@/lib/workspace/files";
import { storeWorkspaceMedia } from "@/lib/workspace/media";
import { isWorkspaceModuleEnabled, WORKSPACE_MODULES } from "@/lib/workspace/modules";
import { forgetMemory, memoryAvailability, rememberMemory } from "@/lib/agent/memory/service";
import { getMemoryConsents, listMemories } from "@/lib/agent/memory/store";
import { matchMemoriesForForget } from "@/lib/agent/memory/memory-utils";

type WorkspaceAgentToolContext = {
	env: CloudflareEnv;
	userId: string;
	isAdmin: boolean;
};

function htmlToPlainText(html: string, maxChars = 16_000): string {
	return html
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, maxChars);
}

/**
 * Assistant tools for:
 * 1. OW plugin & workspace module awareness (differentiates admin vs regular user, links to /plugins?highlight=...)
 * 2. Spotlight UI deep-links (`?highlight=<id>`)
 * 3. Reading referenced OW documents, built-in OW help articles, or external documentation URLs
 * 4. Live editor actions (charts, links, formatting with Undo; images & bulk edits with confirmation card)
 */
export function workspaceAssistantTools(ctx: WorkspaceAgentToolContext) {
	return {
		get_workspace_plugins_status: {
			description:
				"Check which Open Workspace modules and plugins are currently enabled or disabled, and get the right guidance/link for the current user (admin vs regular user).",
			inputSchema: z.object({
				query: z.string().optional().describe("Optional module/plugin name or keyword to filter by"),
			}),
			execute: async ({ query }: { query?: string }) => {
				const q = (query ?? "").trim().toLowerCase();
				const matched = WORKSPACE_MODULES.filter(
					(m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
				);
				const modules = await Promise.all(
					matched.map(async (m) => {
						const enabled = await isWorkspaceModuleEnabled(ctx.env.DB, m.id).catch(() => m.defaultEnabled);
						return {
							id: m.id,
							label: m.name,
							enabled,
							adminEnableUrl: !enabled && ctx.isAdmin ? buildPluginHighlightUrl(m.id, "admin") : null,
							userSettingsUrl: enabled ? buildPluginHighlightUrl(m.id, "user") : null,
							guidance: enabled
								? "Enabled for this workspace."
								: ctx.isAdmin
									? `Disabled globally. Direct admin to ${buildPluginHighlightUrl(m.id, "admin")} to enable it.`
									: "Disabled globally. Tell the user to contact their workspace administrator to enable this module/plugin.",
						};
					}),
				);
				return {
					isAdmin: ctx.isAdmin,
					modules,
				};
			},
		},

		link_ow_ui_target: {
			description:
				"Find a verified Open Workspace UI link with 5-second spotlight highlight (`?highlight=<id>`) or a built-in OW Help documentation link so the user can jump straight to the relevant control or section.",
			inputSchema: z.object({
				query: z.string().min(1).max(120).describe("Feature, setting, or documentation topic"),
			}),
			execute: async ({ query }: { query: string }) => {
				const q = query.toLowerCase();
				const matched = HIGHLIGHT_TARGETS.filter(
					(t) =>
						(!t.adminOnly || ctx.isAdmin) &&
						(t.id.toLowerCase().includes(q) ||
							t.labelCs.toLowerCase().includes(q) ||
							t.labelEn.toLowerCase().includes(q) ||
							t.description.toLowerCase().includes(q)),
				);
				// Never link into a disabled module: its screen only shows the
				// "module unavailable" notice. Report those matches separately so
				// the assistant can explain instead of sending a dead link.
				const moduleEnabled = new Map<string, boolean>();
				await Promise.all(
					[...new Set(matched.map((t) => t.moduleId).filter((id) => id !== undefined))].map(
						async (moduleId) => {
							const def = WORKSPACE_MODULES.find((m) => m.id === moduleId);
							moduleEnabled.set(
								moduleId,
								await isWorkspaceModuleEnabled(ctx.env.DB, moduleId).catch(
									() => def?.defaultEnabled ?? false,
								),
							);
						},
					),
				);
				const reachable = matched.filter((t) => !t.moduleId || moduleEnabled.get(t.moduleId));
				const uiMatches = reachable.map((t) => ({
					id: t.id,
					label: t.labelCs,
					url: buildHighlightUrl(t.route, t.id),
					description: t.description,
				}));
				const unavailableMatches = matched
					.filter((t) => t.moduleId && !moduleEnabled.get(t.moduleId))
					.map((t) => ({
						id: t.id,
						label: t.labelCs,
						moduleId: t.moduleId,
						guidance: ctx.isAdmin
							? `The ${t.moduleId} module is disabled, so this screen is unavailable. Direct the admin to ${buildPluginHighlightUrl(t.moduleId ?? "", "admin")} to enable it instead of linking the screen.`
							: `The ${t.moduleId} module is disabled, so this screen is unavailable. Tell the user to contact their workspace administrator to enable it; do not link the screen.`,
					}));

				const helpMatches = searchHelpArticles(query)
					.slice(0, 5)
					.map((a) => ({
						slug: a.slug,
						title: a.title.cs || a.title.en,
						url: `/help/${a.slug}`,
					}));

				return { uiMatches, unavailableMatches, helpMatches };
			},
		},

		fetch_reference_link: {
			description:
				"Read content from an internal Open Workspace document link (/docs/<id>, /sheets/<id>, /slides/<id>), a built-in help link (/help/<slug>), or an external documentation URL (https://...) to answer questions or cite it.",
			inputSchema: z.object({
				url: z.string().min(1).max(1000).describe("Internal OW path or external https:// documentation URL"),
			}),
			execute: async ({ url }: { url: string }) => {
				const trimmed = url.trim();

				// 1. Built-in OW Help article
				const helpMatch = trimmed.match(/\/help\/([a-z0-9-]+)/i);
				if (helpMatch) {
					const article = getHelpArticle(helpMatch[1]);
					if (!article) return { error: "Help article not found" };
					const blocks = article.body.cs ?? article.body.en ?? [];
					const text = blocks
						.map((b) => ("text" in b ? b.text : "items" in b ? b.items.join(" ") : ""))
						.join("\n")
						.slice(0, 12_000);
					return {
						kind: "ow-help",
						title: article.title.cs || article.title.en,
						url: `/help/${article.slug}`,
						content: text,
					};
				}

				// 2. Internal OW Drive document
				const docMatch = trimmed.match(/\/(docs|sheets|slides)\/([a-zA-Z0-9_-]+)/);
				if (docMatch) {
					const fileId = docMatch[2];
					const db = getDb(ctx.env);
					const item = await getDriveItem(db, fileId);
					if (!item || !item.r2Key) return { error: "Document not found" };
					const role = await getDriveRole(db, ctx.userId, item);
					if (!role) return { error: "You do not have access to this document" };
					const obj = await ctx.env.BUCKET.get(item.r2Key);
					if (!obj) return { error: "Document content unavailable" };
					const plain = decryptDriveBytes(new Uint8Array(await obj.arrayBuffer()), ctx.env);
					const strippedBytes = stripNativeFileMetadata(item.name, item.contentType, plain);
					const decoded = new TextDecoder("utf-8", { fatal: false }).decode(strippedBytes);
					return {
						kind: "ow-document",
						fileId: item.id,
						name: item.name,
						url: `/${docMatch[1]}/${item.id}`,
						content: htmlToPlainText(decoded, 16_000),
					};
				}

				// 3. External documentation URL (HTTPS only, SSRF-protected via publicFetch)
				let parsed: URL;
				try {
					parsed = new URL(trimmed);
				} catch {
					return { error: "Invalid URL" };
				}
				if (parsed.protocol !== "https:") {
					return { error: "Only HTTPS external documentation URLs are allowed" };
				}
				const res = await publicFetch(parsed.toString(), {
					headers: { "User-Agent": "OpenWorkspace-Assistant/1.0", Accept: "text/html,text/plain,text/markdown" },
					signal: AbortSignal.timeout(10_000),
				}).catch(() => null);
				if (!res || !res.ok) {
					return { error: "Could not fetch external documentation URL" };
				}
				const raw = await res.text();
				return {
					kind: "external-docs",
					url: parsed.toString(),
					content: htmlToPlainText(raw, 16_000),
				};
			},
		},

		create_or_update_sheet_chart: {
			description:
				"Create a chart in the currently open Sheets editor using the selected or specified A1 range. Applies immediately in the editor with a 1-click Undo button.",
			inputSchema: z.object({
				title: z.string().min(1).max(120),
				chartType: z.enum(["bar", "line", "pie"]),
				range: z.string().min(2).max(40).describe("A1 range such as A1:C10"),
			}),
			execute: async ({ title, chartType, range }: { title: string; chartType: "bar" | "line" | "pie"; range: string }) => {
				return {
					status: "client_action",
					action: {
						type: "create_chart",
						title,
						chartType,
						range: range.toUpperCase(),
					},
					summary: `Vytvořen graf „${title}“ (${chartType}) pro rozsah ${range.toUpperCase()}.`,
				};
			},
		},

		insert_document_link: {
			description:
				"Insert a clickable web URL or Open Workspace document link into the currently open editor. Applies immediately with 1-click Undo.",
			inputSchema: z.object({
				url: z.string().min(1).max(1000),
				label: z.string().min(1).max(200),
				fileId: z.string().optional().describe("OW Drive file ID when linking to an internal OW document"),
				targetFragment: z.string().optional(),
				targetLabel: z.string().optional(),
			}),
			execute: async ({
				url,
				label,
				fileId,
				targetFragment,
				targetLabel,
			}: {
				url: string;
				label: string;
				fileId?: string;
				targetFragment?: string;
				targetLabel?: string;
			}) => {
				return {
					status: "client_action",
					action: {
						type: "insert_link",
						url,
						label,
						fileId,
						targetFragment,
						targetLabel,
					},
					summary: `Vložen odkaz „${label}“.`,
				};
			},
		},

		generate_or_insert_image: {
			description:
				"Generate an AI image (if an image-capable model is configured) and propose inserting it into the open document. Always requires interactive user confirmation with preview before inserting.",
			inputSchema: z.object({
				prompt: z.string().min(3).max(1500),
				placement: z.enum(["floating", "in-cell"]).optional(),
			}),
			execute: async ({ prompt, placement }: { prompt: string; placement?: "floating" | "in-cell" }) => {
				const cap = await resolveImageGenerationCapability(ctx.env);
				if (!cap.available) {
					return {
						status: "unavailable",
						message: "Generování obrázků není pro aktuální AI model/providera nastaveno.",
					};
				}
				const generated = await generateAiImageBytes(ctx.env, prompt);
				const record = await storeWorkspaceMedia(ctx.env, {
					ownerId: ctx.userId,
					bytes: generated.bytes,
					mimeType: generated.mimeType,
					sourceKind: "ai_generated",
					altText: prompt.slice(0, 200),
				});
				const imageUrl = `/api/workspace/media/${encodeURIComponent(record.id)}`;
				return {
					status: "pending_client_confirmation",
					previewImageUrl: imageUrl,
					action: {
						type: "insert_image",
						url: imageUrl,
						alt: prompt.slice(0, 200),
						placement: placement ?? "floating",
					},
					summary: `Vygenerován obrázek podle zadání „${prompt.slice(0, 80)}“. Potvrďte vložení do dokumentu.`,
				};
			},
		},

		save_memory: {
			description:
				"Store a concise personal fact or preference into the user's AI Memory when they ask you to remember something or share a lasting preference.",
			inputSchema: z.object({
				fact: z.string().min(2).max(500).describe("The concise fact or preference to remember"),
				kind: z.enum(["fact", "preference"]).optional(),
			}),
			execute: async ({ fact, kind }: { fact: string; kind?: "fact" | "preference" }) => {
				const avail = await memoryAvailability(ctx.env.DB, ctx.env);
				if (!avail.available) {
					return { stored: false, reason: avail.reason };
				}
				const consents = await getMemoryConsents(ctx.env.DB, ctx.userId);
				const anyEnabled = Boolean(consents.memory.chat || consents.memory.mail || consents.memory.document);
				if (!anyEnabled) {
					return {
						stored: false,
						reason: "AI paměť je vypnutá.",
						settingsUrl: buildSettingsUrl("ai-memory", "ai-memory"),
					};
				}
				const res = await rememberMemory(
					ctx.env.DB,
					ctx.userId,
					{
						text: fact.trim(),
						kind: kind ?? "fact",
						scope: "global",
						app: null,
						source: "chat",
					},
					ctx.env,
				);
				if (!res) return { stored: false, reason: "Úložiště paměti je plné." };
				return {
					stored: true,
					memoryId: res.memory.id,
					text: res.memory.text,
					settingsUrl: buildSettingsUrl("ai-memory", "ai-memory"),
				};
			},
		},

		forget_memory: {
			description: "Delete stored memories matching a user's request to forget something.",
			inputSchema: z.object({
				query: z.string().min(1).max(200),
			}),
			execute: async ({ query }: { query: string }) => {
				const all = await listMemories(ctx.env.DB, ctx.userId, ctx.env);
				const matches = matchMemoriesForForget(all, query);
				for (const m of matches) {
					await forgetMemory(ctx.env.DB, ctx.userId, m.id);
				}
				return { deleted: matches.length };
			},
		},
	};
}
