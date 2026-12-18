"use client";

import { Checkbox, DateField } from "@/design-system";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Search, Trash2, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import { useVisibleApps } from "@/plugins/use-visible-apps";

type RailAppId = "calendar" | "keep" | "tasks" | "contacts";
type RailTab = RailAppId | null;

type RailPrefs = {
	order: RailAppId[];
	hiddenApps: RailAppId[];
};

const DEFAULT_ORDER: RailAppId[] = ["calendar", "keep", "tasks", "contacts"];
const RAIL_HIDDEN_KEY = "ep-workspace:right-rail-hidden";
const RAIL_PREFS_KEY = "ep-workspace:right-rail-prefs";

const RAIL_META: Record<RailAppId, { appId: string; label: string; icon: string; href: string; activeRing: string }> = {
	calendar: { appId: "app-calendar", label: "OpenCal", icon: WORKSPACE_APP_ICONS.calendar, href: "/calendar", activeRing: "bg-blue-100 ring-2 ring-blue-500/40" },
	keep: { appId: "app-keep", label: "OpenKeep", icon: WORKSPACE_APP_ICONS.keep, href: "/keep", activeRing: "bg-amber-100 ring-2 ring-amber-500/40" },
	tasks: { appId: "app-tasks", label: "OpenTasks", icon: WORKSPACE_APP_ICONS.tasks, href: "/tasks", activeRing: "bg-blue-100 ring-2 ring-blue-500/40" },
	contacts: { appId: "app-contacts", label: "OpenContacts", icon: WORKSPACE_APP_ICONS.contacts, href: "/contacts", activeRing: "bg-blue-100 ring-2 ring-blue-500/40" },
};

type KeepNote = { id: string; title: string; content: string; color: string; pinned: boolean; updatedAt: number };
type WorkspaceTask = { id: string; title: string; dueDate: string | null; completed: boolean; sourceUrl: string | null };
type MiniEvent = { id: string; title: string; location: string; startsAt: string; endsAt: string };
type DirectoryEntry = { id: string; kind: string; name: string; email: string; label?: string };

const HIDDEN_PREFIXES = ["/login", "/register", "/setup", "/welcome", "/book", "/d/", "/f/"];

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
		return { order: validOrder, hiddenApps };
	} catch {
		return { order: DEFAULT_ORDER, hiddenApps: [] };
	}
}

export function WorkspaceSidePanel() {
	const { t, locale } = useLanguage();
	const pathname = usePathname() ?? "/";
	const visibleApps = useVisibleApps();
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
	}, []);

	const updatePrefs = useCallback((next: RailPrefs) => {
		setPrefs(next);
		try {
			localStorage.setItem(RAIL_PREFS_KEY, JSON.stringify(next));
		} catch {
			// ignore
		}
	}, []);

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

	const adminEnabledRailApps = useMemo(() => {
		if (!enabledIds) return [] as RailAppId[];
		return prefs.order.filter((id) => enabledIds.has(RAIL_META[id].appId));
	}, [enabledIds, prefs.order]);

	const shownRailApps = useMemo(
		() => adminEnabledRailApps.filter((id) => !prefs.hiddenApps.includes(id)),
		[adminEnabledRailApps, prefs.hiddenApps],
	);

	const hidden = pathname === "/" || HIDDEN_PREFIXES.some((p) => pathname.startsWith(p));

	// Layouts reserve right padding via --ep-right-rail-width; when the rail is
	// hidden (or absent on this route) the reservation must go too, otherwise a
	// 3rem empty strip stays and the content never expands into it.
	useEffect(() => {
		document.documentElement.style.setProperty("--ep-right-rail-width", hidden || railHidden ? "0px" : "3rem");
	}, [hidden, railHidden]);
	const hasBottomActionBar = pathname.startsWith("/chat") || pathname.startsWith("/meet") || pathname.startsWith("/compose");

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

	// Active-task badge on the rail; the tasks API 403s when the module is
	// disabled, in which case no badge is shown.
	useEffect(() => {
		if (hidden || !enabledIds?.has(RAIL_META.tasks.appId)) return;
		let cancelled = false;
		void authFetch("/api/workspace/tasks", { redirectOnUnauthorized: false })
			.then(async (res) => {
				if (cancelled) return;
				if (!res.ok) {
					setActiveTaskCount(null);
					return;
				}
				const list = ((await res.json()) as { tasks?: WorkspaceTask[] }).tasks ?? [];
				if (!cancelled) setActiveTaskCount(list.filter((task) => !task.completed).length);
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
		}
	}

	async function deleteNote(id: string) {
		await authFetch(`/api/workspace/keep?id=${encodeURIComponent(id)}`, { method: "DELETE" });
		await loadTab("keep");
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

	function railAriaLabel(id: RailAppId) {
		const base = t("workspace.panel.toggle", { app: RAIL_META[id].label });
		return id === "tasks" && activeTaskCount ? `${base} · ${t("workspace.panel.activeTasks", { count: activeTaskCount })}` : base;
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
					className={`fixed right-[calc(env(safe-area-inset-right)+0.75rem)] z-30 flex h-11 w-9 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface text-fg-muted shadow-md transition-colors hover:text-fg ${hasBottomActionBar ? "bottom-20" : "bottom-4"}`}
				>
					<ChevronLeft size={15} />
				</button>
			) : (
				<aside
					aria-label={t("workspace.panel.companion")}
					className="fixed right-0 top-0 bottom-0 z-20 hidden w-12 flex-col items-center justify-between border-l border-[var(--ep-border-subtle)] bg-canvas/95 py-3 backdrop-blur-xs lg:flex"
				>
					<div className="flex flex-col items-center gap-2 pt-14">
						<button
							type="button"
							onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
							title={t("workspace.panel.searchShortcut")}
							aria-label={t("workspace.panel.search")}
							className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted hover:text-fg active:scale-[0.95]"
						>
							<Search size={16} />
						</button>
						{shownRailApps.length > 0 && <div className="my-1 h-px w-5 bg-line" />}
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
									title={meta.label}
									aria-label={railAriaLabel(id)}
									aria-pressed={tab === id}
									className={`relative flex h-9 w-9 items-center justify-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.95] ${
										tab === id ? meta.activeRing : "hover:bg-surface-muted"
									}`}
								>
									<img src={meta.icon} alt={meta.label} className="h-5 w-5" />
									{taskBadge(id)}
								</button>
							);
						})}

						{adminEnabledRailApps.length > 0 && (
							<>
								<div className="my-1 h-px w-5 bg-line" />
								<button
									type="button"
									onClick={() => {
										setTab(null);
										setCustomizing((v) => !v);
									}}
									title={t("workspace.panel.customize")}
									aria-label={t("workspace.panel.customize")}
									aria-expanded={customizing}
									className={`flex h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted hover:text-fg active:scale-[0.95] ${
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
						className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
					>
						<ChevronRight size={16} />
					</button>
				</aside>
			)}

			{/* Mobile / tablet floating companion pill (z-20, under all popups; lifts above bottom input bars on /chat, /meet, /compose) */}
			{!railHidden && shownRailApps.length > 0 && (
				<div
					aria-label={t("workspace.panel.companionMobile")}
					className={`fixed right-3 z-20 flex items-center gap-1 rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 px-2 py-1.5 shadow-lg backdrop-blur-xs lg:hidden ${hasBottomActionBar ? "bottom-20" : "bottom-4"}`}
				>
					{shownRailApps.map((id) => {
						const meta = RAIL_META[id];
						return (
							<button
								key={id}
								type="button"
								onClick={() => setTab((cur) => (cur === id ? null : id))}
								aria-label={railAriaLabel(id)}
								aria-pressed={tab === id}
								className={`relative flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
									tab === id ? meta.activeRing : "hover:bg-surface-muted"
								}`}
							>
								<img src={meta.icon} alt={meta.label} className="h-5 w-5" />
								{taskBadge(id)}
							</button>
						);
					})}
					<button
						type="button"
						onClick={() => toggleRailHidden(true)}
						aria-label={t("workspace.panel.hide")}
						className="flex h-8 w-8 items-center justify-center rounded-full text-fg-muted hover:bg-surface-muted"
					>
						<ChevronRight size={15} />
					</button>
				</div>
			)}

			{/* Customize side panel popover (z-30, under dialogs/dropdowns) */}
			{customizing && !railHidden && (
				<section
					aria-label={t("workspace.panel.customize")}
					className="ep-popover-in fixed right-14 top-28 z-30 w-64 rounded-2xl border border-[var(--ep-border-strong)] bg-surface p-4 shadow-xl"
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
										<span className="truncate">{meta.label}</span>
									</label>
									<div className="flex shrink-0 items-center gap-0.5">
										<button
											type="button"
											disabled={idx === 0}
											onClick={() => moveApp(id, -1)}
											aria-label={t("workspace.panel.moveUp", { app: meta.label })}
											className="rounded p-1 text-fg-muted hover:bg-surface-strong disabled:opacity-30"
										>
											<ArrowUp size={12} />
										</button>
										<button
											type="button"
											disabled={idx === adminEnabledRailApps.length - 1}
											onClick={() => moveApp(id, 1)}
											aria-label={t("workspace.panel.moveDown", { app: meta.label })}
											className="rounded p-1 text-fg-muted hover:bg-surface-strong disabled:opacity-30"
										>
											<ArrowDown size={12} />
										</button>
									</div>
								</div>
							);
						})}
					</div>
				</section>
			)}

			{/* Companion drawer (z-30, strictly BELOW all popups/modals/Ctrl+K). Starts
			    below the 4rem app header on desktop too, so it never covers the header
			    controls (settings / apps / avatar) it would otherwise sit on. */}
			{tab && !railHidden && (
			<section className="ep-drawer-in fixed inset-x-3 top-16 bottom-18 z-30 flex flex-col rounded-2xl border border-[var(--ep-border-subtle)] bg-surface shadow-xl lg:inset-x-auto lg:right-12 lg:top-16 lg:bottom-0 lg:w-80 lg:rounded-none lg:border-b-0 lg:border-r-0">
					<header className="flex h-16 shrink-0 items-center justify-between border-b border-line px-4">
						<div className="flex items-center gap-2">
							<img src={RAIL_META[tab].icon} alt="" className="h-5 w-5" />
							<span className="text-sm font-semibold text-fg">{RAIL_META[tab].label}</span>
						</div>
						<div className="flex items-center gap-2">
							<Link
								href={RAIL_META[tab].href}
								onClick={() => setTab(null)}
								className="text-xs font-medium text-blue-600 hover:underline"
							>
								{t("drive.open")}
							</Link>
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
												{new Date(ev.startsAt).toLocaleString(locale, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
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
