"use client";

import { Checkbox, DateField } from "@/design-system";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Link2, Plus, Search, Settings2, Trash2, X } from "@/components/icons";
import { openContextMenu } from "@/components/context-menu";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { formatUserDate } from "@/lib/time/utils";
import { useVisibleAppsState } from "@/plugins/use-visible-apps";
import type { SidePanelConfig, SidePanelItem } from "@/app/api/profile/side-panel/route";
import {
	AddCustomLinkForm,
	ChatMiniView,
	CustomLinkIframeView,
	DriveMiniView,
	MailMiniView,
} from "@/components/workspace/side-panel-extra-views";
import {
	CrmMiniView,
	DashboardsMiniView,
	NotificationsMiniView,
	QuickActionsMiniView,
	WarehouseMiniView,
} from "@/components/workspace/side-panel-phase5-views";
import { RAIL_PLUGINS, visibleRailPluginIds, type RailPluginId } from "@/components/workspace/rail-registry";

type RailAppId = RailPluginId;
type CustomLinkItem = Extract<SidePanelItem, { kind: "custom-link" }>;
type RailTab = RailAppId | `clink:${string}` | null;

type RailPrefs = {
	order: RailAppId[];
	hiddenApps: RailAppId[];
	customLinks?: CustomLinkItem[];
	drawerWidthPx?: number;
	/** "dashboardId:widgetId" KPI widgets pinned to the Dashboards mini-view. */
	pinnedKpiWidgetIds?: string[];
};

const DEFAULT_ORDER: RailAppId[] = RAIL_PLUGINS.map((p) => p.id);
const RAIL_HIDDEN_KEY = "ep-workspace:right-rail-hidden";
const RAIL_PREFS_KEY = "ep-workspace:right-rail-prefs";

const RAIL_META: Record<RailAppId, { appIds: readonly string[]; labelEn: string; labelCs: string; icon: string; href: string; activeRing: string }> = Object.fromEntries(
	RAIL_PLUGINS.map((p) => [p.id, { appIds: p.appIds, labelEn: p.labelEn, labelCs: p.labelCs, icon: p.icon, href: p.href, activeRing: p.activeRing }]),
) as Record<RailAppId, { appIds: readonly string[]; labelEn: string; labelCs: string; icon: string; href: string; activeRing: string }>;

type KeepNote = { id: string; title: string; content: string; color: string; pinned: boolean; updatedAt: number };
type WorkspaceTask = { id: string; title: string; dueDate: string | null; completed: boolean; sourceUrl: string | null };
type MiniEvent = { id: string; title: string; location: string; startsAt: string; endsAt: string };
type DirectoryEntry = { id: string; kind: string; name: string; email: string; label?: string };

// Routes that belong to a rail app, for the current-module marker (the open
// drawer tab keeps its stronger ring; being in the module is a quiet fill).
const RAIL_CURRENT_PREFIXES: Record<RailAppId, string[]> = Object.fromEntries(
	RAIL_PLUGINS.map((p) => [p.id, p.prefixes]),
) as Record<RailAppId, string[]>;

const HIDDEN_PREFIXES = ["/login", "/register", "/setup", "/welcome", "/forgot-password", "/reset-password", "/backup-recovery", "/onboarding", "/auth/", "/book/", "/c/", "/d/", "/f/", "/sign-doc/", "/mail/confidential/", "/help"];

function loadRailPrefs(): RailPrefs {
	if (typeof window === "undefined") return { order: DEFAULT_ORDER, hiddenApps: [] };
	try {
		const raw = localStorage.getItem(RAIL_PREFS_KEY);
		if (!raw) return { order: DEFAULT_ORDER, hiddenApps: [] };
		const parsed = JSON.parse(raw) as Partial<RailPrefs>;
		const validOrder = Array.isArray(parsed.order)
			? (parsed.order.filter((id): id is RailAppId => DEFAULT_ORDER.includes(id as RailAppId)))
			: DEFAULT_ORDER;
		for (const id of DEFAULT_ORDER) {
			if (!validOrder.includes(id)) validOrder.push(id);
		}
		const hiddenApps = Array.isArray(parsed.hiddenApps)
			? parsed.hiddenApps.filter((id): id is RailAppId => DEFAULT_ORDER.includes(id as RailAppId))
			: [];
		const customLinks = Array.isArray(parsed.customLinks) ? parsed.customLinks : [];
		const drawerWidthPx = typeof parsed.drawerWidthPx === "number" ? Math.max(280, Math.min(560, parsed.drawerWidthPx)) : 320;
		const pinnedKpiWidgetIds = Array.isArray(parsed.pinnedKpiWidgetIds)
			? parsed.pinnedKpiWidgetIds.filter((id): id is string => typeof id === "string" && id.includes(":")).slice(0, 12)
			: [];
		return { order: validOrder, hiddenApps, customLinks, drawerWidthPx, pinnedKpiWidgetIds };
	} catch {
		return { order: DEFAULT_ORDER, hiddenApps: [] };
	}
}

export function WorkspaceSidePanel() {
	const { t, locale } = useLanguage();
	const pathname = usePathname() ?? "/";
	const { apps: visibleApps, failed: appsFailed } = useVisibleAppsState();
	const enabledIds = useMemo(() => (visibleApps ? new Set(visibleApps.map((a) => a.id)) : null), [visibleApps]);

	const [railHidden, setRailHidden] = useState(false);
	const [prefs, setPrefs] = useState<RailPrefs>({ order: DEFAULT_ORDER, hiddenApps: [] });
	const [customizing, setCustomizing] = useState(false);
	const [tab, setTab] = useState<RailTab>(null);

	const [notes, setNotes] = useState<KeepNote[]>([]);
	const [tasks, setTasks] = useState<WorkspaceTask[]>([]);
	const [events, setEvents] = useState<MiniEvent[]>([]);
	const [contacts, setContacts] = useState<DirectoryEntry[]>([]);
	const [contactQuery, setContactQuery] = useState("");
	const [loading, setLoading] = useState(false);
	const [activeTaskCount, setActiveTaskCount] = useState<number | null>(null);

	const [noteTitle, setNoteTitle] = useState("");
	const [noteContent, setNoteContent] = useState("");
	const [taskTitle, setTaskTitle] = useState("");
	const [taskDue, setTaskDue] = useState("");
	const [linkCurrentPage, setLinkCurrentPage] = useState(false);

	useEffect(() => {
		try {
			setRailHidden(localStorage.getItem(RAIL_HIDDEN_KEY) === "true");
			setPrefs(loadRailPrefs());
		} catch {
			// storage optional
		}
		// Sync server-stored side panel configuration across browsers/devices
		void authFetch("/api/profile/side-panel", { redirectOnUnauthorized: false })
			.then((r) => (r.ok ? r.json() : null))
			.then((raw) => {
				const data = raw as { config?: SidePanelConfig | null } | null;
				const cfg = data?.config;
				if (!cfg) return;
				const order: RailAppId[] = [];
				const hiddenApps: RailAppId[] = [];
				const customLinks: CustomLinkItem[] = [];
				for (const item of cfg.items) {
					if (item.kind === "app" && DEFAULT_ORDER.includes(item.appId as RailAppId)) {
						const appKey = item.appId as RailAppId;
						if (!order.includes(appKey)) order.push(appKey);
						if (item.hidden) hiddenApps.push(appKey);
					} else if (item.kind === "custom-link") {
						customLinks.push(item);
					}
				}
				for (const id of DEFAULT_ORDER) if (!order.includes(id)) order.push(id);
				const merged: RailPrefs = { order, hiddenApps, customLinks, drawerWidthPx: cfg.drawerWidthPx, pinnedKpiWidgetIds: cfg.pinnedKpiWidgetIds ?? [] };
				setRailHidden(cfg.hidden);
				setPrefs(merged);
				try {
					localStorage.setItem(RAIL_PREFS_KEY, JSON.stringify(merged));
					localStorage.setItem(RAIL_HIDDEN_KEY, String(cfg.hidden));
				} catch {
					// ignore
				}
			})
			.catch(() => undefined);
	}, []);

	const syncToServer = useCallback((nextPrefs: RailPrefs, hiddenFlag: boolean) => {
		const items: SidePanelItem[] = [
			...nextPrefs.order.map((appId) => ({
				kind: "app" as const,
				id: `app-${appId}`,
				appId,
				mode: "drawer" as const,
				hidden: nextPrefs.hiddenApps.includes(appId),
			})),
			...(nextPrefs.customLinks ?? []),
		];
		const payload: SidePanelConfig = {
			hidden: hiddenFlag,
			drawerWidthPx: nextPrefs.drawerWidthPx ?? 320,
			items,
			pinnedKpiWidgetIds: (nextPrefs.pinnedKpiWidgetIds ?? []).slice(0, 12),
			updatedAt: Date.now(),
		};
		void authFetch("/api/profile/side-panel", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
			redirectOnUnauthorized: false,
		}).catch(() => undefined);
	}, []);

	const updatePrefs = useCallback((next: RailPrefs) => {
		setPrefs(next);
		try {
			localStorage.setItem(RAIL_PREFS_KEY, JSON.stringify(next));
		} catch {
			// ignore
		}
		syncToServer(next, railHidden);
	}, [railHidden, syncToServer]);

	const toggleRailHidden = useCallback((hide: boolean) => {
		setRailHidden(hide);
		if (hide) {
			setTab(null);
			setCustomizing(false);
		}
		try {
			localStorage.setItem(RAIL_HIDDEN_KEY, String(hide));
		} catch {
			// ignore
		}
	}, []);

	// Access gating lives in the registry: module panels need their app,
	// Notifications / Quick Actions need at least one source app they use.
	const adminEnabledRailApps = useMemo(
		() => visibleRailPluginIds(prefs.order, enabledIds),
		[enabledIds, prefs.order],
	);

	const shownRailApps = useMemo(
		() => visibleRailPluginIds(prefs.order, enabledIds, prefs.hiddenApps),
		[enabledIds, prefs.order, prefs.hiddenApps],
	);

	// A panel whose access was revoked (module toggled off, grant removed)
	// must not stay open in the drawer.
	useEffect(() => {
		if (tab && !tab.startsWith("clink:") && enabledIds && !adminEnabledRailApps.includes(tab as RailAppId)) {
			setTab(null);
		}
	}, [tab, enabledIds, adminEnabledRailApps]);

	const hidden = pathname === "/" || appsFailed || HIDDEN_PREFIXES.some((p) => pathname.startsWith(p));

	// /launch docks the assistant message box along the bottom edge with its
	// Send button at the right end, the same shape as the chat/meet/compose
	// bars: at bottom-4 the show-panel tab sat on Send and the mobile
	// companion pill covered the input itself.
	const isLauncher = pathname === "/launch";
	const hasBottomActionBar = isLauncher || pathname.startsWith("/chat") || pathname.startsWith("/meet") || pathname.startsWith("/compose");
	const shownRailCount = shownRailApps.length;

	// Layouts reserve right padding via --ep-right-rail-width; when the rail is
	// hidden (or absent on this route) the reservation must go too, otherwise a
	// 3rem empty strip stays and the content never expands into it. The same
	// effect publishes who owns the bottom-right corner (data-ep-corner, see
	// --ep-fab-min-bottom in globals.css) so the floating AI button stacks
	// above the show-panel tab / companion pill instead of covering it: with
	// the rail hidden the button's right offset collapses to the same corner
	// the tab sits in, and on small screens the pill lifts into its spot
	// above a bottom action bar.
	useEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--ep-right-rail-width", hidden || railHidden ? "0px" : "3rem");
		if (hidden) {
			delete root.dataset.epCorner;
		} else if (railHidden) {
			root.dataset.epCorner = hasBottomActionBar ? "tab-bottom-bar" : "tab";
		} else if (shownRailCount > 0) {
			root.dataset.epCorner = hasBottomActionBar ? "pill-bottom-bar" : "pill";
		} else {
			delete root.dataset.epCorner;
		}
	}, [hidden, railHidden, hasBottomActionBar, shownRailCount]);

	const loadTab = useCallback(async (active: RailTab, q = "") => {
		if (!active) return;
		setLoading(true);
		try {
			if (active === "keep") {
				const res = await authFetch("/api/workspace/keep", { redirectOnUnauthorized: false });
				if (res.ok) setNotes(((await res.json()) as { notes?: KeepNote[] }).notes ?? []);
			} else if (active === "tasks") {
				const res = await authFetch("/api/workspace/tasks", { redirectOnUnauthorized: false });
				if (res.ok) {
					const list = ((await res.json()) as { tasks?: WorkspaceTask[] }).tasks ?? [];
					setTasks(list);
					setActiveTaskCount(list.filter((task) => !task.completed).length);
				}
			} else if (active === "calendar") {
				const res = await authFetch("/api/workspace/mini-calendar", { redirectOnUnauthorized: false });
				if (res.ok) setEvents(((await res.json()) as { events?: MiniEvent[] }).events ?? []);
			} else if (active === "contacts") {
				const res = await authFetch(`/api/contacts/directory?q=${encodeURIComponent(q)}`, { redirectOnUnauthorized: false });
				if (res.ok) setContacts(((await res.json()) as { entries?: DirectoryEntry[] }).entries ?? []);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		if (tab) void loadTab(tab, tab === "contacts" ? contactQuery : "");
	}, [tab, contactQuery, loadTab]);

	// The drawer outlives page navigation, so its cached lists go stale when
	// the underlying app changes them (e.g. a note deleted in Keep): refetch
	// the open tab on navigation, on window focus, and when Keep signals a
	// change. loadTab only replaces state on a successful response.
	useEffect(() => {
		if (!tab) return;
		const refetch = () => void loadTab(tab, tab === "contacts" ? contactQuery : "");
		refetch();
		window.addEventListener("focus", refetch);
		window.addEventListener("ep:keep-changed", refetch);
		return () => {
			window.removeEventListener("focus", refetch);
			window.removeEventListener("ep:keep-changed", refetch);
		};
		// pathname: refetch after navigating (the drawer itself stays mounted);
		// contactQuery is covered by the effect above.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tab, pathname, loadTab]);

	// Active-task badge on the rail; the tasks API 403s when the module is
	// disabled, in which case no badge is shown.
	useEffect(() => {
		if (hidden || !enabledIds?.has("app-tasks")) return;
		let cancelled = false;
		// Lightweight count endpoint: this refetches on every navigation, and
		// the full tasks payload cost ~25 sequential queries for one number.
		void authFetch("/api/workspace/tasks/count", { redirectOnUnauthorized: false })
			.then(async (res) => {
				if (cancelled) return;
				if (!res.ok) {
					setActiveTaskCount(null);
					return;
				}
				const data = (await res.json()) as { active?: number };
				if (!cancelled) setActiveTaskCount(typeof data.active === "number" ? data.active : null);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [enabledIds, hidden, pathname]);

	if (hidden) return null;

	function toggleAppVisibility(id: RailAppId) {
		const isHidden = prefs.hiddenApps.includes(id);
		const hiddenApps = isHidden ? prefs.hiddenApps.filter((x) => x !== id) : [...prefs.hiddenApps, id];
		if (!isHidden && tab === id) setTab(null);
		updatePrefs({ ...prefs, hiddenApps });
	}

	function togglePinnedKpi(pinId: string) {
		const current = prefs.pinnedKpiWidgetIds ?? [];
		const next = current.includes(pinId) ? current.filter((id) => id !== pinId) : [...current, pinId].slice(0, 12);
		updatePrefs({ ...prefs, pinnedKpiWidgetIds: next });
	}

	function moveApp(id: RailAppId, delta: -1 | 1) {
		const idx = prefs.order.indexOf(id);
		const target = idx + delta;
		if (idx < 0 || target < 0 || target >= prefs.order.length) return;
		const nextOrder = [...prefs.order];
		[nextOrder[idx], nextOrder[target]] = [nextOrder[target]!, nextOrder[idx]!];
		updatePrefs({ ...prefs, order: nextOrder });
	}

	async function addNote(e: React.FormEvent) {
		e.preventDefault();
		if (!noteTitle.trim() && !noteContent.trim()) return;
		const res = await authFetch("/api/workspace/keep", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: noteTitle.trim(), content: noteContent.trim() }),
		});
		if (res.ok) {
			setNoteTitle("");
			setNoteContent("");
			await loadTab("keep");
			window.dispatchEvent(new Event("ep:keep-changed"));
		}
	}

	async function deleteNote(id: string) {
		const res = await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
		if (!res?.ok) return;
		await loadTab("keep");
		window.dispatchEvent(new Event("ep:keep-changed"));
	}

	async function addTask(e: React.FormEvent) {
		e.preventDefault();
		if (!taskTitle.trim()) return;
		const res = await authFetch("/api/workspace/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: taskTitle.trim(),
				dueDate: taskDue || null,
				sourceUrl: linkCurrentPage ? pathname : null,
			}),
		});
		if (res.ok) {
			setTaskTitle("");
			setTaskDue("");
			setLinkCurrentPage(false);
			await loadTab("tasks");
		}
	}

	async function toggleTask(t: WorkspaceTask) {
		await authFetch("/api/workspace/tasks", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: t.id, completed: !t.completed }),
		});
		await loadTab("tasks");
	}

	async function deleteTask(id: string) {
		await authFetch(`/api/workspace/tasks?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await loadTab("tasks");
	}

	const inDocsEditor = /^\/docs\/.+/.test(pathname);
	// Open editors stack title/menus + ribbon above the canvas; like the AI
	// drawer, the companion drawer starts below that stack on desktop instead
	// of covering the ribbon's right end.
	const inEditor = /^\/(docs|sheets|slides)\/.+/.test(pathname);
	const isCurrentRailApp = (id: RailAppId) =>
		RAIL_CURRENT_PREFIXES[id].some((p) => pathname === p || pathname.startsWith(p.endsWith("/") ? p : `${p}/`));

	function insertNoteIntoDoc(note: KeepNote) {
		// Keep module gate: this panel only lists Keep when the module is on.
		// Event name mirrors INSERT_KEEP_NOTE_EVENT in docs-editor.tsx (not
		// imported, to keep TipTap out of the panel bundle).
		window.dispatchEvent(new CustomEvent("ep:insert-keep-note", { detail: { title: note.title, content: note.content } }));
		setTab(null);
	}

	function taskBadge(id: RailAppId) {
		if (id !== "tasks" || !activeTaskCount) return null;
		return (
			<span
				aria-hidden="true"
				className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-blue-600 px-1 text-[9px] font-bold leading-none text-white ring-2 ring-canvas dark:bg-blue-500"
			>
				{activeTaskCount > 99 ? "99+" : activeTaskCount}
			</span>
		);
	}

	const railLabel = (id: RailAppId) => (locale.startsWith("cs") ? RAIL_META[id].labelCs : RAIL_META[id].labelEn);

	function railAriaLabel(id: RailAppId) {
		const base = t("workspace.panel.toggle", { app: railLabel(id) });
		return id === "tasks" && activeTaskCount ? `${base} · ${t("workspace.panel.activeTasks", { count: activeTaskCount })}` : base;
	}

	function railAppContextMenu(id: RailAppId) {
		return (event: React.MouseEvent) => {
			event.preventDefault(); event.stopPropagation();
			const meta = RAIL_META[id];
			const idx = adminEnabledRailApps.indexOf(id);
			openContextMenu({ x: event.clientX, y: event.clientY, label: railLabel(id), items: [
				{ label: tab === id ? t("contextMenu.closePanel") : t("contextMenu.openPanel"), icon: <ExternalLink size={15} />, onSelect: () => { setCustomizing(false); setTab((cur) => (cur === id ? null : id)); } },
				{ label: t("contextMenu.open"), icon: <ExternalLink size={15} />, onSelect: () => { window.location.href = meta.href; } },
				{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={15} />, onSelect: () => window.open(meta.href, "_blank", "noopener") },
				{ separator: true },
				{ label: t("workspace.panel.moveUp", { app: railLabel(id) }), icon: <ArrowUp size={15} />, disabled: idx <= 0, onSelect: () => moveApp(id, -1) },
				{ label: t("workspace.panel.moveDown", { app: railLabel(id) }), icon: <ArrowDown size={15} />, disabled: idx < 0 || idx >= adminEnabledRailApps.length - 1, onSelect: () => moveApp(id, 1) },
				{ label: t("workspace.panel.customize"), icon: <Settings2 size={15} />, onSelect: () => { setTab(null); setCustomizing(true); } },
				{ separator: true },
				{ label: t("contextMenu.removeFromPanel"), icon: <X size={15} />, danger: true, onSelect: () => toggleAppVisibility(id) },
			] });
		};
	}

	function customLinkContextMenu(link: CustomLinkItem) {
		return (event: React.MouseEvent) => {
			event.preventDefault(); event.stopPropagation();
			const tabKey = `clink:${link.id}` as const;
			openContextMenu({ x: event.clientX, y: event.clientY, label: link.label, items: [
				...(link.openMode === "new-tab"
					? [{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={15} />, onSelect: () => window.open(link.url, "_blank", "noopener") }]
					: [{ label: tab === tabKey ? t("contextMenu.closePanel") : t("contextMenu.openPanel"), icon: <ExternalLink size={15} />, onSelect: () => { setCustomizing(false); setTab((cur) => (cur === tabKey ? null : tabKey)); } }]),
				{ label: t("contextMenu.copyLink"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(link.url).catch(() => undefined) },
				{ label: t("workspace.panel.customize"), icon: <Settings2 size={15} />, onSelect: () => { setTab(null); setCustomizing(true); } },
				{ separator: true },
				{ label: t("contextMenu.removeFromPanel"), icon: <Trash2 size={15} />, danger: true, onSelect: () => { if (tab === tabKey) setTab(null); updatePrefs({ ...prefs, customLinks: (prefs.customLinks ?? []).filter((x) => x.id !== link.id) }); } },
			] });
		};
	}

	return (
		<>
			{/* Desktop & mobile show-panel tab when hidden */}
			{railHidden ? (
				<button
					type="button"
					onClick={() => toggleRailHidden(false)}
					title={t("workspace.panel.show")}
					aria-label={t("workspace.panel.show")}
					// Above bottom input bars at every width: at lg:bottom-4 this
					// tab sat on top of the chat Send button when the rail was hidden.
					// On /launch only the phone layout needs the lift (the box spans
					// the width there); on desktop it is a centred column the corner
					// tab never reaches, so the tab keeps its usual spot.
					className={`fixed right-[calc(env(safe-area-inset-right)+0.75rem)] z-30 flex h-11 w-9 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface text-fg-muted shadow-md transition-[bottom,color,transform] duration-200 ease-[var(--ep-ease-out)] motion-reduce:transition-none hover:text-fg active:scale-[0.95] ${isLauncher ? "bottom-20 lg:bottom-4" : hasBottomActionBar ? "bottom-20" : "bottom-4"}`}
				>
					<ChevronLeft size={15} />
				</button>
			) : (
				<aside
					aria-label={t("workspace.panel.companion")}
					className="fixed right-0 top-0 bottom-0 z-20 hidden w-12 flex-col items-center justify-between border-l border-[var(--ep-border-subtle)] bg-canvas/95 py-3 backdrop-blur-xs lg:flex"
				>
					<div className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto pt-14 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
						<button
							type="button"
							onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
							title={t("workspace.panel.searchShortcut")}
							aria-label={t("workspace.panel.search")}
							className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-muted transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted hover:text-fg active:scale-[0.95]"
						>
							<Search size={16} />
						</button>
						{shownRailApps.length > 0 && <div className="my-1 h-px w-5 shrink-0 bg-line" />}
						{shownRailApps.map((id) => {
							const meta = RAIL_META[id];
							return (
								<button
									key={id}
									type="button"
									onClick={() => {
										setCustomizing(false);
										setTab((cur) => (cur === id ? null : id));
									}}
									title={railLabel(id)}
									aria-label={railAriaLabel(id)}
									onContextMenu={railAppContextMenu(id)}
									aria-pressed={tab === id}
									aria-current={isCurrentRailApp(id) ? "page" : undefined}
									className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.95] ${
										tab === id ? meta.activeRing : isCurrentRailApp(id) ? "bg-surface-muted hover:bg-surface-strong" : "hover:bg-surface-muted"
									}`}
								>
									<img src={meta.icon} alt={railLabel(id)} className="h-5 w-5" />
									{taskBadge(id)}
								</button>
							);
						})}

						{(prefs.customLinks ?? []).filter((l) => !l.hidden).length > 0 && <div className="my-1 h-px w-5 shrink-0 bg-line" />}
						{(prefs.customLinks ?? [])
							.filter((l) => !l.hidden)
							.map((link) => {
								const tabKey = `clink:${link.id}` as const;
								if (link.openMode === "new-tab") {
									return (
										<a
											key={link.id}
											href={link.url}
											target="_blank"
											rel="noreferrer"
											title={link.label}
											onContextMenu={customLinkContextMenu(link)}
											className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm transition hover:bg-surface-muted"
										>
											{link.iconValue || "🔗"}
										</a>
									);
								}
								return (
									<button
										key={link.id}
										type="button"
										onClick={() => {
											setCustomizing(false);
											setTab((cur) => (cur === tabKey ? null : tabKey));
										}}
										title={link.label}
										onContextMenu={customLinkContextMenu(link)}
										className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm transition ${
											tab === tabKey ? "bg-accent/15 ring-2 ring-accent/40" : "hover:bg-surface-muted"
										}`}
									>
										{link.iconValue || "🔗"}
									</button>
								);
							})}

						{adminEnabledRailApps.length > 0 && (
							<>
								<div className="my-1 h-px w-5 shrink-0 bg-line" />
								<button
									type="button"
									data-ow-highlight="side-panel-customize"
									onClick={() => {
										setTab(null);
										setCustomizing((v) => !v);
									}}
									title={t("workspace.panel.customize")}
									aria-label={t("workspace.panel.customize")}
									aria-expanded={customizing}
									className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-muted transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted hover:text-fg active:scale-[0.95] ${
										customizing ? "bg-surface-muted text-fg" : ""
									}`}
								>
									<Plus size={16} />
								</button>
							</>
						)}
					</div>

					<button
						type="button"
						onClick={() => toggleRailHidden(true)}
						title={t("workspace.panel.hide")}
						aria-label={t("workspace.panel.hide")}
						className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
					>
						<ChevronRight size={16} />
					</button>
				</aside>
			)}

			{/* Mobile / tablet floating companion pill (z-20, under all popups; lifts above bottom input bars on /chat, /meet, /compose and the /launch assistant box) */}
			{!railHidden && shownRailApps.length > 0 && (
				<div
					aria-label={t("workspace.panel.companionMobile")}
					className={`fixed right-3 z-20 flex max-w-[calc(100vw-1.5rem)] items-center gap-1 overflow-x-auto rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 px-2 py-1.5 shadow-lg backdrop-blur-xs transition-[bottom] duration-200 ease-[var(--ep-ease-out)] motion-reduce:transition-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:hidden ${hasBottomActionBar ? "bottom-20" : "bottom-4"}`}
				>
					{shownRailApps.map((id) => {
						const meta = RAIL_META[id];
						return (
							<button
								key={id}
								type="button"
								onClick={() => setTab((cur) => (cur === id ? null : id))}
								aria-label={railAriaLabel(id)}
								onContextMenu={railAppContextMenu(id)}
								aria-pressed={tab === id}
								aria-current={isCurrentRailApp(id) ? "page" : undefined}
								className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
									tab === id ? meta.activeRing : isCurrentRailApp(id) ? "bg-surface-muted" : "hover:bg-surface-muted"
								}`}
							>
								<img src={meta.icon} alt={railLabel(id)} className="h-5 w-5" />
								{taskBadge(id)}
							</button>
						);
					})}
					{(prefs.customLinks ?? [])
						.filter((l) => !l.hidden)
						.map((link) => {
							const tabKey = `clink:${link.id}` as const;
							if (link.openMode === "new-tab") {
								return (
									<a
										key={link.id}
										href={link.url}
										target="_blank"
										rel="noreferrer"
										title={link.label}
										aria-label={link.label}
										onContextMenu={customLinkContextMenu(link)}
										className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm transition hover:bg-surface-muted"
									>
										{link.iconValue || "🔗"}
									</a>
								);
							}
							return (
								<button
									key={link.id}
									type="button"
									onClick={() => setTab((cur) => (cur === tabKey ? null : tabKey))}
									title={link.label}
									aria-label={link.label}
									aria-pressed={tab === tabKey}
									onContextMenu={customLinkContextMenu(link)}
									className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm transition ${
										tab === tabKey ? "bg-accent/15 ring-2 ring-accent/40" : "hover:bg-surface-muted"
									}`}
								>
									{link.iconValue || "🔗"}
								</button>
							);
						})}
					<button
						type="button"
						onClick={() => toggleRailHidden(true)}
						aria-label={t("workspace.panel.hide")}
						className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-surface-muted"
					>
						<ChevronDown size={15} />
					</button>
				</div>
			)}

			{/* Customize side panel popover (z-30, under dialogs/dropdowns) */}
			{customizing && !railHidden && (
				<section
					aria-label={t("workspace.panel.customize")}
					className="ep-popover-in fixed right-14 top-28 z-30 max-h-[calc(100dvh-8rem)] w-64 overflow-y-auto rounded-2xl border border-[var(--ep-border-strong)] bg-surface p-4 shadow-xl"
				>
					<div className="mb-3 flex items-center justify-between">
						<h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.panel.apps")}</h3>
						<button
							type="button"
							onClick={() => setCustomizing(false)}
							aria-label={t("workspace.panel.closeCustomize")}
							className="rounded-full p-1 text-fg-muted hover:bg-surface-muted hover:text-fg"
						>
							<X size={14} />
						</button>
					</div>
					<div className="space-y-2">
						{adminEnabledRailApps.map((id, idx) => {
							const meta = RAIL_META[id];
							const visible = !prefs.hiddenApps.includes(id);
							return (
								<div key={id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-muted">
									<label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs font-medium text-fg">
										<Checkbox
											checked={visible}
											onChange={() => toggleAppVisibility(id)}
										/>
										<img src={meta.icon} alt="" className="h-4 w-4 shrink-0" />
										<span className="truncate">{railLabel(id)}</span>
									</label>
									<div className="flex shrink-0 items-center gap-0.5">
										<button
											type="button"
											disabled={idx === 0}
											onClick={() => moveApp(id, -1)}
											aria-label={t("workspace.panel.moveUp", { app: railLabel(id) })}
											className="rounded p-1 text-fg-muted hover:bg-surface-strong disabled:opacity-30"
										>
											<ArrowUp size={12} />
										</button>
										<button
											type="button"
											disabled={idx === adminEnabledRailApps.length - 1}
											onClick={() => moveApp(id, 1)}
											aria-label={t("workspace.panel.moveDown", { app: railLabel(id) })}
											className="rounded p-1 text-fg-muted hover:bg-surface-strong disabled:opacity-30"
										>
											<ArrowDown size={12} />
										</button>
									</div>
								</div>
							);
						})}
					</div>

					{(prefs.customLinks ?? []).length > 0 && (
						<div className="mt-3 space-y-1.5 border-t border-line pt-3">
							<p className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
								{locale === "cs" ? "Vlastní odkazy" : "Custom links"}
							</p>
							{(prefs.customLinks ?? []).map((link) => (
								<div key={link.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs hover:bg-surface-muted">
									<span className="truncate text-fg">
										{link.iconValue} {link.label}
									</span>
									<button
										type="button"
										onClick={() =>
											updatePrefs({
												...prefs,
												customLinks: (prefs.customLinks ?? []).filter((x) => x.id !== link.id),
											})
										}
										className="rounded p-1 text-fg-muted hover:text-red-600"
										title="Delete"
									>
										<Trash2 size={12} />
									</button>
								</div>
							))}
						</div>
					)}

					<div className="mt-3">
						<AddCustomLinkForm
							onAdd={(item) =>
								updatePrefs({
									...prefs,
									customLinks: [...(prefs.customLinks ?? []), item],
								})
							}
						/>
					</div>
				</section>
			)}

			{/* Companion drawer (z-30, strictly BELOW all popups/modals/Ctrl+K). Starts
			    below the 4rem app header on desktop too, so it never covers the header
			    controls (settings / apps / avatar) it would otherwise sit on. */}
			{tab && !railHidden && (
			<section
				style={{ width: typeof window !== "undefined" && window.innerWidth >= 1024 ? `${prefs.drawerWidthPx ?? 320}px` : undefined }}
				className={`ep-drawer-in fixed inset-x-3 top-16 bottom-18 z-30 flex flex-col rounded-2xl border border-[var(--ep-border-subtle)] bg-surface shadow-xl lg:inset-x-auto lg:right-12 lg:bottom-0 lg:rounded-none lg:border-b-0 lg:border-r-0 ${inEditor ? "lg:top-[12.5rem]" : "lg:top-16"}`}
			>
					{/* Resizable left edge handle on desktop */}
					<div
						onPointerDown={(e) => {
							e.preventDefault();
							const startX = e.clientX;
							const startWidth = prefs.drawerWidthPx ?? 320;
							const onMove = (ev: PointerEvent) => {
								const nextWidth = Math.max(280, Math.min(560, startWidth + (startX - ev.clientX)));
								setPrefs((p) => ({ ...p, drawerWidthPx: nextWidth }));
							};
							const onUp = (ev: PointerEvent) => {
								window.removeEventListener("pointermove", onMove);
								window.removeEventListener("pointerup", onUp);
								const finalWidth = Math.max(280, Math.min(560, startWidth + (startX - ev.clientX)));
								updatePrefs({ ...prefs, drawerWidthPx: finalWidth });
							};
							window.addEventListener("pointermove", onMove);
							window.addEventListener("pointerup", onUp);
						}}
						className="absolute inset-y-0 left-0 hidden w-1.5 cursor-col-resize hover:bg-accent/30 lg:block"
					/>
					<header className="flex h-16 shrink-0 items-center justify-between border-b border-line px-4">
						{tab.startsWith("clink:") ? (
							(() => {
								const link = (prefs.customLinks ?? []).find((l) => `clink:${l.id}` === tab);
								return (
									<div className="flex items-center gap-2">
										<span>{link?.iconValue || "🔗"}</span>
										<span className="truncate text-sm font-semibold text-fg">{link?.label || "Link"}</span>
									</div>
								);
							})()
						) : (
							<div className="flex items-center gap-2">
								<img src={RAIL_META[tab as RailAppId].icon} alt="" className="h-5 w-5" />
								<span className="text-sm font-semibold text-fg">{railLabel(tab as RailAppId)}</span>
							</div>
						)}
						<div className="flex items-center gap-2">
							{!tab.startsWith("clink:") && (
								<Link
									href={RAIL_META[tab as RailAppId].href}
									onClick={() => setTab(null)}
									className="text-xs font-medium text-blue-600 hover:underline"
								>
									{t("drive.open")}
								</Link>
							)}
							<button
								type="button"
								onClick={() => setTab(null)}
								aria-label={t("workspace.panel.close")}
								className="rounded-full p-1 text-fg-muted hover:bg-surface-muted hover:text-fg"
							>
								<X size={15} />
							</button>
						</div>
					</header>

					<div className="min-h-0 flex-1 overflow-y-auto p-3">
						{tab === "drive" && <DriveMiniView />}
						{tab === "chat" && <ChatMiniView />}
						{tab === "mail" && <MailMiniView />}
						{tab === "crm" && <CrmMiniView />}
						{tab === "warehouse" && <WarehouseMiniView />}
						{tab === "dashboards" && <DashboardsMiniView pinnedKpiWidgetIds={prefs.pinnedKpiWidgetIds ?? []} onTogglePinnedKpi={togglePinnedKpi} />}
						{tab === "notifications" && enabledIds && <NotificationsMiniView enabledAppIds={enabledIds} />}
						{tab === "quick-actions" && enabledIds && <QuickActionsMiniView enabledAppIds={enabledIds} />}
						{tab.startsWith("clink:") && (() => {
							const link = (prefs.customLinks ?? []).find((l) => `clink:${l.id}` === tab);
							return link ? <CustomLinkIframeView item={link} /> : null;
						})()}
						{tab === "keep" && (
							<div className="space-y-3">
								<form onSubmit={(e) => void addNote(e)} className="space-y-2 rounded-xl border border-line bg-surface-subtle p-2.5">
									<input
										value={noteTitle}
										onChange={(e) => setNoteTitle(e.target.value)}
										placeholder={t("tasks.titleLabel")}
										className="w-full bg-transparent text-xs font-semibold text-fg outline-none placeholder:text-fg-muted"
									/>
									<textarea
										rows={2}
										value={noteContent}
										onChange={(e) => setNoteContent(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !e.shiftKey) {
												e.preventDefault();
												void addNote(e as unknown as React.FormEvent);
											}
										}}
										placeholder={t("keep.takeNote")}
										className="w-full resize-none bg-transparent text-xs text-fg-body outline-none placeholder:text-fg-muted"
									/>
									<div className="flex justify-end">
										<button
											type="submit"
											className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-500 px-3 py-1 text-[11px] font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-amber-600 active:scale-[0.97]"
										>
											<Plus size={12} /> {t("keep.addNote")}
										</button>
									</div>
								</form>
								{loading ? (
									<p className="text-xs text-fg-muted">{t("keep.loadingNotes")}</p>
								) : notes.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("keep.emptyNotes")}</p>
								) : (
									notes.map((n) => (
										<div key={n.id} className="group rounded-xl border border-line bg-surface p-3 shadow-2xs">
											<div className="flex items-start justify-between gap-2">
												<p className="text-xs font-semibold text-fg">{n.title || t("keep.untitled")}</p>
												<button type="button" onClick={() => void deleteNote(n.id)} aria-label={t("keep.deleteNote")} className="text-fg-subtle hover:text-red-600">
													<Trash2 size={13} />
												</button>
											</div>
											{n.content && <p className="mt-1 whitespace-pre-wrap text-xs text-fg-secondary">{n.content}</p>}
											{inDocsEditor && (
												<button
													type="button"
													onClick={() => insertNoteIntoDoc(n)}
													className="mt-2 whitespace-nowrap rounded-full border border-amber-300 px-2.5 py-1 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"
												>
													{t("workspace.panel.insertIntoDoc")}
												</button>
											)}
										</div>
									))
								)}
							</div>
						)}

						{tab === "tasks" && (
							<div className="space-y-3">
								<form onSubmit={(e) => void addTask(e)} className="space-y-2 rounded-xl border border-line bg-surface-subtle p-2.5">
									<input
										value={taskTitle}
										onChange={(e) => setTaskTitle(e.target.value)}
										placeholder={t("workspace.panel.addTaskPlaceholder")}
										className="w-full bg-transparent text-xs font-medium text-fg outline-none placeholder:text-fg-muted"
									/>
									<div className="flex items-center justify-between gap-2">
										<DateField
											value={taskDue}
											onChange={(e) => setTaskDue(e.target.value)}
											containerClassName="w-auto" className="h-7 px-2 text-[11px] text-fg-secondary"
										/>
										<label className="flex items-center gap-1 text-[11px] text-fg-muted">
											<Checkbox  checked={linkCurrentPage} onChange={(e) => setLinkCurrentPage(e.target.checked)} />
											{t("workspace.panel.linkPage")}
										</label>
										<button
											type="submit"
											className="whitespace-nowrap rounded-full bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-blue-700 active:scale-[0.97]"
										>
											{t("tasks.add")}
										</button>
									</div>
								</form>
								{loading ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.loadingTasks")}</p>
								) : tasks.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.allCaughtUp")}</p>
								) : (
									tasks.map((task) => (
										<div key={task.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-muted">
											<Checkbox  checked={task.completed} onChange={() => void toggleTask(task)} className="mt-0.5 rounded-full" />
											<div className="min-w-0 flex-1">
												<p className={`text-xs ${task.completed ? "text-fg-muted line-through" : "text-fg"}`}>{task.title}</p>
												<div className="mt-0.5 flex flex-wrap items-center gap-2">
													{task.dueDate && <span className="text-[10px] text-fg-muted">{new Date(`${task.dueDate}T00:00:00`).toLocaleDateString(locale)}</span>}
													{task.sourceUrl && (
														<Link href={task.sourceUrl} className="text-[10px] font-medium text-blue-600 hover:underline">
															{t("workspace.panel.openLinked")}
														</Link>
													)}
												</div>
											</div>
											<button type="button" onClick={() => void deleteTask(task.id)} aria-label={t("workspace.panel.deleteTask")} className="text-fg-subtle hover:text-red-600">
												<Trash2 size={13} />
											</button>
										</div>
									))
								)}
							</div>
						)}

						{tab === "calendar" && (
							<div className="space-y-2">
								<p className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{t("workspace.panel.next7Days")}</p>
								{loading ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.loadingEvents")}</p>
								) : events.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.noEvents")}</p>
								) : (
									events.map((ev) => (
										<Link key={ev.id} href="/calendar" className="block rounded-xl border border-line p-2.5 hover:bg-surface-muted">
											<p className="text-xs font-semibold text-fg">{ev.title}</p>
											<p className="mt-0.5 text-[11px] text-fg-muted">
												{formatUserDate(new Date(ev.startsAt), { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
											</p>
											{ev.location && <p className="mt-0.5 truncate text-[11px] text-fg-subtle">{ev.location}</p>}
										</Link>
									))
								)}
							</div>
						)}

						{tab === "contacts" && (
							<div className="space-y-2.5">
								<input
									value={contactQuery}
									onChange={(e) => setContactQuery(e.target.value)}
									placeholder={t("workspace.panel.searchContacts")}
									className="w-full rounded-lg border border-line bg-surface-subtle px-2.5 py-1.5 text-xs text-fg outline-none focus:border-blue-500"
								/>
								{loading ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.loadingContacts")}</p>
								) : contacts.length === 0 ? (
									<p className="text-xs text-fg-muted">{t("workspace.panel.noContacts")}</p>
								) : (
									contacts.map((c) => (
										<div key={`${c.kind}-${c.id}`} className="rounded-xl border border-line p-2.5">
											<p className="truncate text-xs font-semibold text-fg">{c.name}</p>
											<p className="truncate text-[11px] text-fg-muted">{c.email}</p>
										</div>
									))
								)}
							</div>
						)}
					</div>
				</section>
			)}
		</>
	);
}
