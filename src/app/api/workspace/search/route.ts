import { and, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { calendarEvents, contacts, driveItems, driveShares, messages } from "@/db/schema";
import { requireUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { classifyDriveFile, workspaceFileUrl } from "@/lib/workspace/files";
import { getEnabledModulesMap, isWorkspaceModuleEnabled, WORKSPACE_KIND_MODULE } from "@/lib/workspace/modules";
import { parseWorkspaceSearchQuery, type DriveTypeFilter, type SearchScope } from "@/lib/workspace/search-query";
import { searchDriveContent } from "@/lib/drive-search/service";

export type WorkspaceSearchResult = {
	id: string;
	category: "mail" | "drive" | "calendar" | "contacts" | "keep" | "tasks" | "forms";
	title: string;
	subtitle: string;
	href: string;
	icon: string;
	timestamp?: string;
	badge?: string;
};

function matchesText(haystack: (string | null | undefined)[], needle: string): boolean {
	if (!needle) return true;
	const lower = needle.toLowerCase();
	return haystack.some((v) => typeof v === "string" && v.toLowerCase().includes(lower));
}

function matchesDriveType(item: { kind: string; name: string; contentType: string }, filter?: DriveTypeFilter): boolean {
	if (!filter) return true;
	if (filter === "folder") return item.kind === "folder";
	if (item.kind !== "file") return false;
	if (filter === "pdf") return item.contentType.includes("pdf") || item.name.toLowerCase().endsWith(".pdf");
	if (filter === "image") return item.contentType.startsWith("image/");
	return classifyDriveFile(item.name, item.contentType) === filter;
}

export async function GET(request: Request) {
	const env = getEnv();
	let user;
	try {
		user = await requireUser(env, request);
	} catch {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const url = new URL(request.url);
	// Cap the query so an oversized q cannot make every matcher scan megabytes of needle.
	const rawQ = (url.searchParams.get("q") ?? "").slice(0, 200);
	const scopeParam = (url.searchParams.get("scope") ?? "all") as SearchScope;
	const parsed = parseWorkspaceSearchQuery(rawQ, scopeParam);

	// Allow explicit query params from filter chips to supplement inline operators.
	const fromFilter = (url.searchParams.get("from")?.trim().slice(0, 200) || parsed.from || "").toLowerCase();
	const afterStr = url.searchParams.get("after")?.trim() || parsed.after;
	const beforeStr = url.searchParams.get("before")?.trim() || parsed.before;
	const unreadOnly = url.searchParams.get("unread") === "1" || Boolean(parsed.unread);
	const starredOnly = url.searchParams.get("starred") === "1" || Boolean(parsed.starred);
	const driveType = (url.searchParams.get("type")?.trim() || parsed.driveType || undefined) as DriveTypeFilter | undefined;
	const scope = parsed.scope;
	const text = parsed.text;

	const afterDate = afterStr ? new Date(`${afterStr}T00:00:00Z`) : null;
	const beforeDate = beforeStr ? new Date(`${beforeStr}T23:59:59Z`) : null;

	const db = getDb(env);
	// Disabled modules contribute no results (Keep/Tasks/Forms already
	// checked below; Mail/Calendar/Contacts were leaking titles + dead
	// links into their disabled screens).
	const enabledModules = await getEnabledModulesMap(env.DB);
	const results: WorkspaceSearchResult[] = [];

	const tasks: Promise<void>[] = [];

	if ((scope === "all" || scope === "mail") && enabledModules.mail) {
		tasks.push(
			(async () => {
				try {
					const conds = [eq(messages.userId, user.id)];
					if (unreadOnly) conds.push(eq(messages.read, false));
					if (starredOnly) conds.push(eq(messages.starred, true));
					const rows = await db
						.select({
							id: messages.id,
							subject: messages.subject,
							fromAddr: messages.fromAddr,
							toAddr: messages.toAddr,
							snippet: messages.snippet,
							read: messages.read,
							createdAt: messages.createdAt,
						})
						.from(messages)
						.where(and(...conds))
						.orderBy(desc(messages.createdAt))
						.limit(120);

					let count = 0;
					for (const m of rows) {
						if (count >= 12) break;
						if (fromFilter && !m.fromAddr.toLowerCase().includes(fromFilter)) continue;
						if (afterDate && m.createdAt < afterDate) continue;
						if (beforeDate && m.createdAt > beforeDate) continue;
						if (!matchesText([m.subject, m.fromAddr, m.toAddr, m.snippet], text)) continue;
						results.push({
							id: `mail:${m.id}`,
							category: "mail",
							title: m.subject || "(No subject)",
							subtitle: `${m.fromAddr}${m.snippet ? ` — ${m.snippet}` : ""}`,
							href: `/inbox/${m.id}`,
							icon: "/icons/apps/mail.svg",
							timestamp: m.createdAt.toISOString(),
							badge: m.read ? undefined : "Unread",
						});
						count += 1;
					}
				} catch {
					// Ignore if messages table is unavailable.
				}
			})(),
		);
	}

	if (scope === "all" || scope === "drive") {
		tasks.push(
			(async () => {
				try {
					const sharedRows = await db
						.select({ itemId: driveShares.itemId })
						.from(driveShares)
						.where(eq(driveShares.userId, user.id));
					const sharedIds = sharedRows.map((r) => r.itemId);

					const rows = await db
						.select()
						.from(driveItems)
						.where(
							and(
								isNull(driveItems.trashedAt),
								isNull(driveItems.uploadId),
								sharedIds.length > 0
									? or(
											eq(driveItems.ownerId, user.id),
											inArray(driveItems.id, sharedIds),
											inArray(driveItems.parentId, sharedIds),
										)
									: eq(driveItems.ownerId, user.id),
							),
						)
						.orderBy(desc(driveItems.updatedAt))
						.limit(160);

					const candidates = rows.filter(
						(item) =>
							(!afterDate || item.updatedAt >= afterDate) &&
							(!beforeDate || item.updatedAt <= beforeDate) &&
							matchesDriveType(item, driveType) &&
							matchesText([item.name], text),
					);

					// An item inside a trashed folder is trashed with it, even though
					// its own trashedAt is still null. Walk the parent chains of the
					// candidates level by level and drop any with a trashed (or
					// missing) ancestor.
					const ancestorState = new Map<string, { parentId: string | null; trashed: boolean }>();
					let frontier = [...new Set(candidates.map((item) => item.parentId).filter((id): id is string => Boolean(id)))];
					for (let depth = 0; frontier.length > 0 && depth < 64; depth += 1) {
						const parents = await db
							.select({ id: driveItems.id, parentId: driveItems.parentId, trashedAt: driveItems.trashedAt })
							.from(driveItems)
							.where(inArray(driveItems.id, frontier));
						const next: string[] = [];
						for (const parent of parents) {
							ancestorState.set(parent.id, { parentId: parent.parentId, trashed: parent.trashedAt !== null });
							if (parent.parentId && !ancestorState.has(parent.parentId)) next.push(parent.parentId);
						}
						frontier = [...new Set(next)];
					}
					const hasTrashedAncestor = (item: (typeof candidates)[number]): boolean => {
						const seen = new Set<string>();
						let parentId = item.parentId;
						while (parentId) {
							if (seen.has(parentId)) return true;
							seen.add(parentId);
							const ancestor = ancestorState.get(parentId);
							if (!ancestor || ancestor.trashed) return true;
							parentId = ancestor.parentId;
						}
						return false;
					};

					let count = 0;
					for (const item of candidates) {
						if (count >= 12) break;
						if (hasTrashedAncestor(item)) continue;

						const docKind = item.kind === "file" ? classifyDriveFile(item.name, item.contentType) : null;
						const href =
							item.kind === "folder"
								? `/drive?folder=${encodeURIComponent(item.id)}`
								: docKind && enabledModules[WORKSPACE_KIND_MODULE[docKind]]
									? workspaceFileUrl(docKind, item.id)
									: `/drive${item.parentId ? `?folder=${encodeURIComponent(item.parentId)}` : ""}`;
						const icon =
							docKind === "doc"
								? "/icons/formats/opendocs.svg"
								: docKind === "sheet"
									? "/icons/formats/opensheets.svg"
									: docKind === "slide"
										? "/icons/formats/openslides.svg"
										: "/icons/apps/drive.svg";

						results.push({
							id: `drive:${item.id}`,
							category: "drive",
							title: item.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet)$/i, ""),
							subtitle: item.kind === "folder" ? "Folder in Drive" : docKind ? docKind.toUpperCase() : item.contentType,
							href,
							icon,
							timestamp: item.updatedAt.toISOString(),
							badge: item.kind === "folder" ? "Folder" : docKind?.toUpperCase(),
						});
						count += 1;
					}

					// Full-text: files whose *content* matches (PDF/Office/text,
					// OCR when configured), with a snippet. Permission and
					// version are re-checked inside searchDriveContent; name
					// matches above are not repeated.
					if (text.trim().length >= 2 && !starredOnly) {
						const seen = new Set(results.filter((r) => r.category === "drive").map((r) => r.id));
						const hits = await searchDriveContent(env, user, text, 12).catch(() => []);
						for (const hit of hits) {
							if (seen.has(`drive:${hit.itemId}`)) continue;
							const docKind = classifyDriveFile(hit.name, hit.contentType);
							if (driveType && !matchesDriveType({ kind: "file", name: hit.name, contentType: hit.contentType }, driveType)) continue;
							results.push({
								id: `drive:${hit.itemId}`,
								category: "drive",
								title: hit.name.replace(/\.(opendocs|opensheets|openslides|epdoc|epsheet)$/i, ""),
								subtitle: hit.snippet,
								href: docKind && enabledModules[WORKSPACE_KIND_MODULE[docKind]]
									? workspaceFileUrl(docKind, hit.itemId)
									: "/drive",
								icon: "/icons/apps/drive.svg",
								timestamp: hit.updatedAt,
								badge: "In file",
							});
						}
					}
				} catch {
					// Ignore if drive tables are unavailable.
				}
			})(),
		);
	}

	if ((scope === "all" || scope === "calendar") && enabledModules.calendar) {
		tasks.push(
			(async () => {
				try {
					const conds = [eq(calendarEvents.userId, user.id)];
					if (afterDate) conds.push(gte(calendarEvents.startsAt, afterDate));
					if (beforeDate) conds.push(lte(calendarEvents.startsAt, beforeDate));
					const rows = await db
						.select({
							id: calendarEvents.id,
							title: calendarEvents.title,
							description: calendarEvents.description,
							location: calendarEvents.location,
							startsAt: calendarEvents.startsAt,
						})
						.from(calendarEvents)
						.where(and(...conds))
						.orderBy(desc(calendarEvents.startsAt))
						.limit(80);

					let count = 0;
					for (const ev of rows) {
						if (count >= 10) break;
						if (!matchesText([ev.title, ev.description, ev.location], text)) continue;
						results.push({
							id: `cal:${ev.id}`,
							category: "calendar",
							title: ev.title,
							subtitle: ev.location || ev.description || "Calendar event",
							href: "/calendar",
							icon: "/icons/apps/calendar.svg",
							timestamp: ev.startsAt.toISOString(),
						});
						count += 1;
					}
				} catch {
					// Ignore if calendar table is unavailable.
				}
			})(),
		);
	}

	if ((scope === "all" || scope === "contacts") && enabledModules.contacts) {
		tasks.push(
			(async () => {
				try {
					const rows = await db
						.select({
							id: contacts.id,
							email: contacts.email,
							displayName: contacts.displayName,
						})
						.from(contacts)
						.where(eq(contacts.userId, user.id))
						.limit(120);

					let count = 0;
					for (const c of rows) {
						if (count >= 10) break;
						if (!matchesText([c.displayName, c.email], text)) continue;
						results.push({
							id: `contact:${c.id}`,
							category: "contacts",
							title: c.displayName || c.email,
							subtitle: c.email,
							href: "/contacts",
							icon: "/icons/apps/contacts.svg",
						});
						count += 1;
					}
				} catch {
					// Ignore if contacts table is unavailable.
				}
			})(),
		);
	}


	// Keep / Tasks / Forms live in lazily-created raw-SQL tables (not drizzle
	// schema) and are module-gated; a disabled module or missing table simply
	// contributes no results.
	if (scope === "all" || scope === "keep") {
		tasks.push(
			(async () => {
				try {
					if (!(await isWorkspaceModuleEnabled(env.DB, "keep"))) return;
					const { results: rows } = await env.DB
						.prepare(
							`SELECT id, title, content, pinned, updated_at FROM ep_keep_notes
							 WHERE user_id = ? AND trashed_at IS NULL AND archived = 0
							 ORDER BY pinned DESC, updated_at DESC LIMIT 120`,
						)
						.bind(user.id)
						.all<{ id: string; title: string; content: string; pinned: number; updated_at: number }>();
					let count = 0;
					for (const note of rows ?? []) {
						if (count >= 10) break;
						if (!matchesText([note.title, note.content], text)) continue;
						results.push({
							id: `keep:${note.id}`,
							category: "keep",
							title: note.title || "(Untitled note)",
							subtitle: note.content.replace(/\s+/g, " ").trim().slice(0, 120) || "Keep note",
							href: "/keep",
							icon: "/icons/apps/keep.svg",
							timestamp: new Date(Number(note.updated_at)).toISOString(),
							badge: note.pinned ? "Pinned" : undefined,
						});
						count += 1;
					}
				} catch {
					// Ignore if the Keep table is unavailable.
				}
			})(),
		);
	}

	if (scope === "all" || scope === "tasks") {
		tasks.push(
			(async () => {
				try {
					if (!(await isWorkspaceModuleEnabled(env.DB, "tasks"))) return;
					const { results: rows } = await env.DB
						.prepare(
							`SELECT id, title, notes, list_name, due_date, completed, updated_at FROM ep_tasks
							 WHERE user_id = ?
							 ORDER BY completed ASC, updated_at DESC LIMIT 120`,
						)
						.bind(user.id)
						.all<{ id: string; title: string; notes: string; list_name: string; due_date: string | null; completed: number; updated_at: number }>();
					let count = 0;
					for (const task of rows ?? []) {
						if (count >= 10) break;
						if (!matchesText([task.title, task.notes, task.list_name], text)) continue;
						results.push({
							id: `task:${task.id}`,
							category: "tasks",
							title: task.title,
							subtitle: [task.list_name, task.due_date ? `Due ${task.due_date.slice(0, 10)}` : ""].filter(Boolean).join(" · "),
							href: "/tasks",
							icon: "/icons/apps/tasks.svg",
							timestamp: new Date(Number(task.updated_at)).toISOString(),
							badge: task.completed ? "Done" : undefined,
						});
						count += 1;
					}
				} catch {
					// Ignore if the Tasks table is unavailable.
				}
			})(),
		);
	}

	if (scope === "all" || scope === "forms") {
		tasks.push(
			(async () => {
				try {
					if (!(await isWorkspaceModuleEnabled(env.DB, "forms"))) return;
					const { results: rows } = await env.DB
						.prepare(
							`SELECT id, title, description, updated_at FROM ep_forms
							 WHERE owner_id = ?
							 ORDER BY updated_at DESC LIMIT 120`,
						)
						.bind(user.id)
						.all<{ id: string; title: string; description: string; updated_at: number }>();
					let count = 0;
					for (const form of rows ?? []) {
						if (count >= 10) break;
						if (!matchesText([form.title, form.description], text)) continue;
						results.push({
							id: `form:${form.id}`,
							category: "forms",
							title: form.title,
							subtitle: form.description || "Form",
							href: `/forms/${form.id}`,
							icon: "/icons/apps/forms.svg",
							timestamp: new Date(Number(form.updated_at)).toISOString(),
						});
						count += 1;
					}
				} catch {
					// Ignore if the Forms table is unavailable.
				}
			})(),
		);
	}

	await Promise.all(tasks);

	return NextResponse.json({ results, parsed }, { headers: { "Cache-Control": "no-store" } });
}
