"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, List, Plus, Search, Star } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import { useVisibleApps } from "@/plugins/use-visible-apps";

/**
 * Unified overview ("Přehled"), ported from docs-google-com HomeHub: a
 * start-a-new-file template band, recent files across Docs/Sheets/Slides/Forms
 * with kind filters, and Keep/Tasks summary boxes. Everything is wired to the
 * real workspace APIs; module visibility comes from useVisibleApps, with the
 * per-module API gates (403) as the fallback while that answer is unknown.
 */

type FileKind = "doc" | "sheet" | "slide" | "form";
type KindFilter = "all" | FileKind | "starred";

type RecentItem = {
	id: string;
	kind: FileKind;
	title: string;
	url: string;
	updatedAt: number;
	/** Drive-backed kinds only; forms have no star backend. */
	starred: boolean | null;
	/** Metadata excerpt (form description / file size), never file content. */
	detail: string;
};

type KeepNote = {
	id: string;
	title: string;
	content: string;
	color: string;
	pinned: boolean;
	updatedAt: number;
};

type TaskItem = {
	id: string;
	title: string;
	dueDate: string | null;
	completed: boolean;
	starred: boolean;
	updatedAt: number;
};

const KIND_ICON: Record<FileKind, string> = {
	doc: WORKSPACE_APP_ICONS.docs,
	sheet: WORKSPACE_APP_ICONS.sheets,
	slide: WORKSPACE_APP_ICONS.slides,
	form: WORKSPACE_APP_ICONS.forms,
};

const KIND_LABEL_KEY: Record<FileKind, TranslationKey> = {
	doc: "overview.kind.doc",
	sheet: "overview.kind.sheet",
	slide: "overview.kind.slide",
	form: "overview.kind.form",
};

const KIND_APP_ID: Record<FileKind, string> = {
	doc: "app-docs",
	sheet: "app-sheets",
	slide: "app-slides",
	form: "app-forms",
};

type TemplateCard = {
	kind: FileKind;
	templateId: string | null;
	titleKey: TranslationKey;
	subtitleKey: TranslationKey;
};

/** Blank + one built-in template per kind, mirroring the HomeHub gallery. */
const TEMPLATES: TemplateCard[] = [
	{ kind: "doc", templateId: null, titleKey: "overview.template.blankDoc", subtitleKey: "overview.kind.docPlural" },
	{ kind: "doc", templateId: "tpl-doc-meeting", titleKey: "overview.template.meetingNotes", subtitleKey: "overview.kind.docPlural" },
	{ kind: "sheet", templateId: null, titleKey: "overview.template.blankSheet", subtitleKey: "overview.kind.sheetPlural" },
	{ kind: "sheet", templateId: "tpl-sheet-budget", titleKey: "overview.template.monthlyBudget", subtitleKey: "overview.kind.sheetPlural" },
	{ kind: "slide", templateId: null, titleKey: "overview.template.blankSlide", subtitleKey: "overview.kind.slidePlural" },
	{ kind: "slide", templateId: "tpl-slide-pitch", titleKey: "overview.template.pitchDeck", subtitleKey: "overview.kind.slidePlural" },
	{ kind: "form", templateId: null, titleKey: "overview.template.blankForm", subtitleKey: "overview.kind.formPlural" },
	{ kind: "form", templateId: "rsvp", titleKey: "overview.template.eventRsvp", subtitleKey: "overview.kind.formPlural" },
];

const FILE_EXT: Record<Exclude<FileKind, "form">, string> = {
	doc: ".epdoc",
	sheet: ".epsheet",
	slide: ".pptx",
};

const KEEP_COLOR_STYLES: Record<string, string> = {
	default: "bg-surface border-line",
	yellow: "bg-amber-50 border-amber-200 dark:bg-amber-950/35 dark:border-amber-800/50",
	blue: "bg-blue-50 border-blue-200 dark:bg-blue-950/35 dark:border-blue-800/50",
	green: "bg-emerald-50 border-emerald-200 dark:bg-emerald-950/35 dark:border-emerald-800/50",
	pink: "bg-rose-50 border-rose-200 dark:bg-rose-950/35 dark:border-rose-800/50",
	purple: "bg-purple-50 border-purple-200 dark:bg-purple-950/35 dark:border-purple-800/50",
};

const RECENT_LIMIT = 50;

function formatSize(bytes: number, locale: string): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "";
	const units = ["B", "KB", "MB", "GB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: value >= 10 || unit === 0 ? 0 : 1 }).format(value)} ${units[unit]}`;
}

function relativeDate(timestamp: number, locale: string): string {
	const diffMs = timestamp - Date.now();
	const abs = Math.abs(diffMs);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (abs < 60_000) return rtf.format(Math.round(diffMs / 1000), "second");
	if (abs < 3_600_000) return rtf.format(Math.round(diffMs / 60_000), "minute");
	if (abs < 86_400_000) return rtf.format(Math.round(diffMs / 3_600_000), "hour");
	if (abs < 30 * 86_400_000) return rtf.format(Math.round(diffMs / 86_400_000), "day");
	return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(timestamp);
}

function dueLabel(dueDate: string, locale: string): { label: string; overdue: boolean } {
	// due_date is stored as a date (YYYY-MM-DD) or datetime string.
	const date = new Date(dueDate.length === 10 ? `${dueDate}T23:59:59` : dueDate);
	if (Number.isNaN(date.getTime())) return { label: dueDate, overdue: false };
	const today = new Date();
	const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
	const startOfDue = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
	const dayDiff = Math.round((startOfDue - startOfToday) / 86_400_000);
	const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (dayDiff >= -1 && dayDiff <= 6) return { label: rtf.format(dayDiff, "day"), overdue: dayDiff < 0 };
	return {
		label: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date),
		overdue: dayDiff < 0,
	};
}

export function OverviewHub() {
	const { t, locale } = useLanguage();
	const router = useRouter();
	const visibleApps = useVisibleApps();

	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState(false);
	const [items, setItems] = useState<RecentItem[]>([]);
	const [filesHasMore, setFilesHasMore] = useState(false);
	const [notes, setNotes] = useState<KeepNote[] | null>(null);
	const [tasks, setTasks] = useState<TaskItem[] | null>(null);
	// Which module APIs answered at all; the fallback gate while useVisibleApps is unknown.
	const [apiOk, setApiOk] = useState<Record<string, boolean>>({});
	const [filter, setFilter] = useState<KindFilter>("all");
	const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
	const [creating, setCreating] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [newMenuOpen, setNewMenuOpen] = useState(false);

	const enabledIds = useMemo(
		() => (visibleApps ? new Set(visibleApps.map((app) => app.id)) : null),
		[visibleApps],
	);
	const moduleOn = useCallback(
		(appId: string) => {
			// visibleApps lists Forms/Keep/Tasks unconditionally; their real gate is
			// the module check inside their APIs, so trust the API answer for those.
			if (appId === "app-forms" || appId === "app-keep" || appId === "app-tasks") return Boolean(apiOk[appId]);
			if (enabledIds) return enabledIds.has(appId);
			if (appId === "app-drive") return Boolean(apiOk["app-docs"]);
			return Boolean(apiOk[appId]);
		},
		[enabledIds, apiOk],
	);

	const reload = useCallback(async () => {
		setLoading(true);
		setLoadError(false);
		const [filesRes, formsRes, keepRes, tasksRes] = await Promise.allSettled([
			authFetch(`/api/workspace/files?limit=${RECENT_LIMIT}`),
			authFetch("/api/workspace/forms"),
			authFetch("/api/workspace/keep?view=notes"),
			authFetch("/api/workspace/tasks"),
		]);

		const ok: Record<string, boolean> = {};
		const recent: RecentItem[] = [];
		let anyOk = false;

		if (filesRes.status === "fulfilled" && filesRes.value.ok) {
			anyOk = true;
			ok["app-docs"] = ok["app-sheets"] = ok["app-slides"] = true;
			const data = (await filesRes.value.json().catch(() => ({}))) as {
				files?: { id: string; name: string; kind: Exclude<FileKind, "form">; size: number; starred?: boolean; url: string; updatedAt: string }[];
				hasMore?: boolean;
			};
			setFilesHasMore(Boolean(data.hasMore));
			for (const file of data.files ?? []) {
				recent.push({
					id: file.id,
					kind: file.kind,
					title: file.name.replace(/\.(epdoc|epsheet|pptx)$/i, ""),
					url: file.url,
					updatedAt: new Date(file.updatedAt).getTime() || 0,
					starred: Boolean(file.starred),
					detail: formatSize(file.size, locale),
				});
			}
		}

		if (formsRes.status === "fulfilled" && formsRes.value.ok) {
			anyOk = true;
			ok["app-forms"] = true;
			const data = (await formsRes.value.json().catch(() => ({}))) as {
				forms?: { id: string; title: string; description: string; fields?: unknown[]; responseCount?: number; updatedAt: number }[];
			};
			for (const form of data.forms ?? []) {
				recent.push({
					id: form.id,
					kind: "form",
					title: form.title,
					url: `/forms/${form.id}`,
					updatedAt: Number(form.updatedAt) || 0,
					starred: null,
					detail: form.description?.trim() || t("overview.formMeta", { fields: form.fields?.length ?? 0, responses: form.responseCount ?? 0 }),
				});
			}
		}

		if (keepRes.status === "fulfilled" && keepRes.value.ok) {
			anyOk = true;
			ok["app-keep"] = true;
			const data = (await keepRes.value.json().catch(() => ({}))) as { notes?: KeepNote[] };
			setNotes(data.notes ?? []);
		} else {
			setNotes(null);
		}

		if (tasksRes.status === "fulfilled" && tasksRes.value.ok) {
			anyOk = true;
			ok["app-tasks"] = true;
			const data = (await tasksRes.value.json().catch(() => ({}))) as { tasks?: TaskItem[] };
			setTasks(data.tasks ?? []);
		} else {
			setTasks(null);
		}

		setApiOk(ok);
		setItems(recent.sort((a, b) => b.updatedAt - a.updatedAt));
		setLoadError(!anyOk);
		setLoading(false);
	}, [locale, t]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const visibleItems = useMemo(
		() => items.filter((item) => moduleOn(KIND_APP_ID[item.kind])),
		[items, moduleOn],
	);
	const filteredItems = useMemo(() => {
		if (filter === "all") return visibleItems;
		if (filter === "starred") return visibleItems.filter((item) => item.starred);
		return visibleItems.filter((item) => item.kind === filter);
	}, [visibleItems, filter]);

	const templates = TEMPLATES.filter((tpl) => moduleOn(KIND_APP_ID[tpl.kind]));
	const showKeep = moduleOn("app-keep") && notes !== null;
	const showTasks = moduleOn("app-tasks") && tasks !== null;
	const upcomingTasks = useMemo(() => {
		if (!tasks) return [];
		return tasks
			.filter((task) => !task.completed)
			.sort((a, b) => {
				if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
				if (a.dueDate) return -1;
				if (b.dueDate) return 1;
				return b.updatedAt - a.updatedAt;
			})
			.slice(0, 4);
	}, [tasks]);

	async function createFrom(tpl: TemplateCard) {
		const key = `${tpl.kind}-${tpl.templateId ?? "blank"}`;
		if (creating) return;
		setCreating(key);
		setActionError(null);
		try {
			if (tpl.kind === "form") {
				const res = await authFetch("/api/workspace/forms", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(tpl.templateId ? { templateId: tpl.templateId, title: t(tpl.titleKey) } : {}),
				});
				const data = (await res.json().catch(() => ({}))) as { form?: { id: string } };
				if (res.ok && data.form?.id) {
					router.push(`/forms/${data.form.id}`);
					return;
				}
				throw new Error(`HTTP ${res.status}`);
			}
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					kind: tpl.kind,
					templateId: tpl.templateId ?? undefined,
					name: tpl.templateId ? `${t(tpl.titleKey)}${FILE_EXT[tpl.kind]}` : undefined,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { url: string } };
			if (res.ok && data.file?.url) {
				router.push(data.file.url);
				return;
			}
			throw new Error(`HTTP ${res.status}`);
		} catch {
			setActionError(t("overview.createFailed"));
			setCreating(null);
		}
	}

	async function toggleStar(item: RecentItem) {
		if (item.starred === null) return;
		const next = !item.starred;
		setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, starred: next } : entry)));
		try {
			const res = next
				? await authFetch("/api/drive/starred", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ itemId: item.id }),
					})
				: await authFetch(`/api/drive/starred?itemId=${encodeURIComponent(item.id)}`, { method: "DELETE" });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
		} catch {
			setItems((prev) => prev.map((entry) => (entry.id === item.id && entry.kind === item.kind ? { ...entry, starred: !next } : entry)));
			setActionError(t("overview.starFailed"));
		}
	}

	// Shared "+ New" menu: blank file kinds reuse createFrom, note/task open
	// their module page where the composer is autofocused.
	const newMenuItems: { id: string; appId: string; labelKey: TranslationKey; icon: string; run: () => void }[] = ([
		{ id: "doc", appId: "app-docs", labelKey: "overview.kind.doc", icon: KIND_ICON.doc, run: () => void createFrom({ kind: "doc", templateId: null, titleKey: "overview.template.blankDoc", subtitleKey: "overview.kind.docPlural" }) },
		{ id: "sheet", appId: "app-sheets", labelKey: "overview.kind.sheet", icon: KIND_ICON.sheet, run: () => void createFrom({ kind: "sheet", templateId: null, titleKey: "overview.template.blankSheet", subtitleKey: "overview.kind.sheetPlural" }) },
		{ id: "slide", appId: "app-slides", labelKey: "overview.kind.slide", icon: KIND_ICON.slide, run: () => void createFrom({ kind: "slide", templateId: null, titleKey: "overview.template.blankSlide", subtitleKey: "overview.kind.slidePlural" }) },
		{ id: "form", appId: "app-forms", labelKey: "overview.kind.form", icon: KIND_ICON.form, run: () => void createFrom({ kind: "form", templateId: null, titleKey: "overview.template.blankForm", subtitleKey: "overview.kind.formPlural" }) },
		{ id: "note", appId: "app-keep", labelKey: "overview.newNote", icon: WORKSPACE_APP_ICONS.keep, run: () => router.push("/keep") },
		{ id: "task", appId: "app-tasks", labelKey: "overview.newTask", icon: WORKSPACE_APP_ICONS.tasks, run: () => router.push("/tasks") },
	] as { id: string; appId: string; labelKey: TranslationKey; icon: string; run: () => void }[]).filter((item) => moduleOn(item.appId));

	const filterPills: { value: KindFilter; labelKey: TranslationKey }[] = [
		{ value: "all", labelKey: "overview.filter.all" },
		{ value: "doc", labelKey: "overview.kind.docPlural" },
		{ value: "sheet", labelKey: "overview.kind.sheetPlural" },
		{ value: "slide", labelKey: "overview.kind.slidePlural" },
		{ value: "form", labelKey: "overview.kind.formPlural" },
		{ value: "starred", labelKey: "overview.filter.starred" },
	];

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6 lg:pr-14">
				<Link href="/launch" className="flex shrink-0 items-center gap-2.5">
					<img src={WORKSPACE_APP_ICONS.overview} alt="" className="h-9 w-9" />
					<span className="text-xl font-medium tracking-tight">{t("overview.title")}</span>
				</Link>
				<button
					type="button"
					onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))}
					className="hidden h-11 w-full max-w-xl items-center gap-3 rounded-full bg-surface-muted px-4 text-sm text-fg-muted transition-colors hover:bg-surface-strong md:flex"
				>
					<Search size={18} />
					<span>{t("overview.searchPlaceholder")}</span>
					<kbd className="ml-auto rounded bg-surface px-2 py-0.5 text-xs font-medium text-fg-muted shadow-xs">Ctrl K</kbd>
				</button>
				<div className="flex items-center gap-2">
					{newMenuItems.length > 0 && (
						<div className="relative">
							<button
								type="button"
								onClick={() => setNewMenuOpen((v) => !v)}
								aria-haspopup="menu"
								aria-expanded={newMenuOpen}
								className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
							>
								<Plus size={16} /> {t("overview.newMenu")}
							</button>
							{newMenuOpen && (
								<>
									<button
										type="button"
										aria-hidden="true"
										tabIndex={-1}
										onClick={() => setNewMenuOpen(false)}
										className="fixed inset-0 z-30 cursor-default"
									/>
									<div
										role="menu"
										className="ep-popover-in absolute right-0 z-40 mt-2 w-56 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-xl"
									>
										{newMenuItems.map((item) => (
											<button
												key={item.id}
												type="button"
												role="menuitem"
												disabled={creating !== null}
												onClick={() => {
													setNewMenuOpen(false);
													item.run();
												}}
												className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-muted disabled:opacity-60"
											>
												<img src={item.icon} alt="" className="h-5 w-5 shrink-0" />
												<span className="truncate">{t(item.labelKey)}</span>
											</button>
										))}
									</div>
								</>
							)}
						</div>
					)}
					{moduleOn("app-drive") && (
						<Link
							href="/drive"
							className="rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body transition-colors hover:bg-surface-muted"
						>
							{t("account.drive")}
						</Link>
					)}
					<WorkspaceAppControls />
				</div>
			</header>

			{actionError && (
				<div role="alert" className="mx-auto mt-4 flex max-w-6xl items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200 sm:mx-6 lg:mx-auto">
					<span>{actionError}</span>
					<button type="button" onClick={() => setActionError(null)} className="shrink-0 font-medium underline">
						{t("overview.dismiss")}
					</button>
				</div>
			)}

			{templates.length > 0 && (
				<section aria-label={t("overview.startNew")} className="border-b border-line bg-surface-subtle py-8">
					<div className="mx-auto max-w-6xl px-4 sm:px-6">
						<div className="mb-5 flex flex-wrap items-end justify-between gap-2">
							<h1 className="text-2xl font-medium tracking-tight sm:text-3xl">{t("overview.startNew")}</h1>
							<span className="text-xs text-fg-muted">{t("overview.autosaveHint")}</span>
						</div>
						<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
							{templates.map((tpl) => {
								const key = `${tpl.kind}-${tpl.templateId ?? "blank"}`;
								return (
									<button
										key={key}
										type="button"
										disabled={creating !== null}
										onClick={() => void createFrom(tpl)}
										className="group flex flex-col text-left transition-transform duration-150 ease-[var(--ep-ease-out)] active:scale-[0.98] disabled:opacity-60"
									>
										<span className="flex h-28 w-full items-center justify-center rounded-2xl border border-line bg-surface transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ep-ease-out)] [@media(hover:hover)]:group-hover:-translate-y-0.5 [@media(hover:hover)]:group-hover:shadow-md sm:h-32">
											<span className="relative">
												<img src={KIND_ICON[tpl.kind]} alt="" className="h-12 w-12" />
												{tpl.templateId === null && (
													<span className="absolute -bottom-1 -right-2 grid h-5 w-5 place-items-center rounded-full border border-line bg-surface text-fg-secondary">
														<Plus size={12} />
													</span>
												)}
											</span>
										</span>
										<span className="mt-2 text-sm font-medium">
											{creating === key ? t("overview.creating") : t(tpl.titleKey)}
										</span>
										<span className="text-xs text-fg-muted">{t(tpl.subtitleKey)}</span>
									</button>
								);
							})}
						</div>
					</div>
				</section>
			)}

			<main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
				<section aria-label={t("overview.recent")}>
					<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
						<h2 className="text-xl font-medium tracking-tight">{t("overview.recent")}</h2>
						<div className="flex flex-wrap items-center gap-2">
							<div className="flex flex-wrap gap-1.5" role="group" aria-label={t("overview.recent")}>
								{filterPills
									.filter((pill) => pill.value === "all" || pill.value === "starred" || moduleOn(KIND_APP_ID[pill.value]))
									.map((pill) => (
										<button
											key={pill.value}
											type="button"
											onClick={() => setFilter(pill.value)}
											aria-pressed={filter === pill.value}
											className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
												filter === pill.value
													? "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100"
													: "border border-line bg-surface text-fg-body hover:bg-surface-muted"
											}`}
										>
											{t(pill.labelKey)}
										</button>
									))}
							</div>
							<div className="flex gap-1">
								<button
									type="button"
									onClick={() => setViewMode("grid")}
									aria-label={t("overview.viewGrid")}
									aria-pressed={viewMode === "grid"}
									className={`grid h-9 w-9 place-items-center rounded-full transition-colors ${viewMode === "grid" ? "bg-surface-muted text-fg" : "text-fg-muted hover:bg-surface-muted"}`}
								>
									<span aria-hidden="true" className="grid grid-cols-2 gap-0.5">
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
										<span className="h-1.5 w-1.5 rounded-[2px] bg-current" />
									</span>
								</button>
								<button
									type="button"
									onClick={() => setViewMode("list")}
									aria-label={t("overview.viewList")}
									aria-pressed={viewMode === "list"}
									className={`grid h-9 w-9 place-items-center rounded-full transition-colors ${viewMode === "list" ? "bg-surface-muted text-fg" : "text-fg-muted hover:bg-surface-muted"}`}
								>
									<List size={17} />
								</button>
							</div>
						</div>
					</div>

					{loading ? (
						<p className="text-sm text-fg-muted">{t("overview.loading")}</p>
					) : loadError ? (
						<div className="rounded-2xl border border-line bg-surface p-10 text-center text-sm text-fg-muted">
							<p>{t("overview.loadFailed")}</p>
							<button
								type="button"
								onClick={() => void reload()}
								className="mt-4 rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700"
							>
								{t("overview.retry")}
							</button>
						</div>
					) : filteredItems.length === 0 ? (
						<div className="rounded-2xl border border-dashed border-line bg-surface p-10 text-center text-sm text-fg-muted">
							{t(filter === "starred" ? "overview.emptyStarred" : "overview.emptyRecent")}
						</div>
					) : viewMode === "grid" ? (
						<div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
							{filteredItems.map((item) => (
								<article key={`${item.kind}-${item.id}`} className="group relative flex flex-col overflow-hidden rounded-2xl border border-line bg-surface transition-shadow [@media(hover:hover)]:hover:shadow-md">
									<Link href={item.url} className="flex flex-1 flex-col">
										<span className="flex h-32 flex-col justify-between bg-surface-subtle p-4">
											<img src={KIND_ICON[item.kind]} alt="" className="h-9 w-9" />
											<span className="line-clamp-2 text-sm font-medium">{item.title}</span>
											{item.detail && <span className="line-clamp-1 text-xs text-fg-muted">{item.detail}</span>}
										</span>
										<span className="flex items-center gap-2.5 px-4 py-3">
											<img src={KIND_ICON[item.kind]} alt="" className="h-6 w-6 shrink-0" />
											<span className="min-w-0">
												<span className="block truncate text-sm font-medium">{item.title}</span>
												<span className="block text-xs text-fg-muted" title={new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(item.updatedAt)}>
													{t(KIND_LABEL_KEY[item.kind])} · {relativeDate(item.updatedAt, locale)}
												</span>
											</span>
										</span>
									</Link>
									{item.starred !== null && (
										<button
											type="button"
											onClick={() => void toggleStar(item)}
											aria-label={t(item.starred ? "overview.unstar" : "overview.star")}
											aria-pressed={item.starred}
											className={`absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-surface/90 shadow-xs transition-colors hover:bg-surface ${item.starred ? "text-amber-500" : "text-fg-muted"}`}
										>
											<Star size={15} weight={item.starred ? "fill" : "regular"} />
										</button>
									)}
								</article>
							))}
						</div>
					) : (
						<div className="overflow-hidden rounded-2xl border border-line bg-surface">
							{filteredItems.map((item, index) => (
								<div key={`${item.kind}-${item.id}`} className={`flex items-center gap-3 px-4 py-3 ${index > 0 ? "border-t border-line" : ""}`}>
									<Link href={item.url} className="flex min-w-0 flex-1 items-center gap-3">
										<img src={KIND_ICON[item.kind]} alt="" className="h-6 w-6 shrink-0" />
										<span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
										<span className="hidden shrink-0 rounded-full bg-surface-muted px-2.5 py-0.5 text-xs text-fg-secondary sm:inline">
											{t(KIND_LABEL_KEY[item.kind])}
										</span>
										<span className="shrink-0 text-xs text-fg-muted" title={new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(item.updatedAt)}>
											{relativeDate(item.updatedAt, locale)}
										</span>
									</Link>
									{item.starred !== null && (
										<button
											type="button"
											onClick={() => void toggleStar(item)}
											aria-label={t(item.starred ? "overview.unstar" : "overview.star")}
											aria-pressed={item.starred}
											className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors hover:bg-surface-muted ${item.starred ? "text-amber-500" : "text-fg-muted"}`}
										>
											<Star size={15} weight={item.starred ? "fill" : "regular"} />
										</button>
									)}
								</div>
							))}
						</div>
					)}

					{!loading && filesHasMore && filter === "all" && (
						<p className="mt-3 text-xs text-fg-muted">{t("overview.showingLatest", { count: RECENT_LIMIT })}</p>
					)}
				</section>

				{(showKeep || showTasks) && (
					<div className={`mt-10 grid gap-4 ${showKeep && showTasks ? "lg:grid-cols-2" : ""}`}>
						{showKeep && (
							<section aria-label={t("overview.keepNotes")} className="rounded-2xl border border-line bg-surface p-5">
								<div className="mb-4 flex items-center justify-between gap-3">
									<h3 className="flex items-center gap-2 font-semibold">
										<img src={WORKSPACE_APP_ICONS.keep} alt="" className="h-6 w-6" />
										{t("overview.keepNotes")}
									</h3>
									<Link href="/keep" className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface-muted">
										{t("overview.openKeep")} <ArrowRight size={14} />
									</Link>
								</div>
								{notes.length === 0 ? (
									<p className="text-sm text-fg-muted">{t("overview.keepEmpty")}</p>
								) : (
									<div className="flex flex-col gap-2">
										{notes.slice(0, 3).map((note) => (
											<Link
												key={note.id}
												href="/keep"
												className={`block min-w-0 rounded-xl border px-3.5 py-2.5 transition-shadow [@media(hover:hover)]:hover:shadow-sm ${KEEP_COLOR_STYLES[note.color] ?? KEEP_COLOR_STYLES.default}`}
											>
												<span className="block truncate text-sm font-semibold">{note.title || t("overview.untitledNote")}</span>
												{note.content && <span className="block truncate text-xs text-fg-secondary">{note.content}</span>}
											</Link>
										))}
									</div>
								)}
							</section>
						)}

						{showTasks && (
							<section aria-label={t("overview.upcomingTasks")} className="rounded-2xl border border-line bg-surface p-5">
								<div className="mb-4 flex items-center justify-between gap-3">
									<h3 className="flex items-center gap-2 font-semibold">
										<img src={WORKSPACE_APP_ICONS.tasks} alt="" className="h-6 w-6" />
										{t("overview.upcomingTasks")}
									</h3>
									<Link href="/tasks" className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs font-medium transition-colors hover:bg-surface-muted">
										{t("overview.openTasks")} <ArrowRight size={14} />
									</Link>
								</div>
								{upcomingTasks.length === 0 ? (
									<p className="text-sm text-fg-muted">{t("overview.tasksDone")}</p>
								) : (
									<div className="flex flex-col gap-2">
										{upcomingTasks.map((task) => {
											const due = task.dueDate ? dueLabel(task.dueDate, locale) : null;
											return (
												<Link
													key={task.id}
													href="/tasks"
													className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-subtle px-3.5 py-2.5 transition-colors hover:bg-surface-muted"
												>
													<span className="flex min-w-0 items-center gap-2">
														<span className="truncate text-sm font-medium">{task.title}</span>
														{task.starred && <Star size={13} weight="fill" className="shrink-0 text-amber-500" />}
													</span>
													{due && (
														<span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${due.overdue ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-100"}`}>
															{due.label}
														</span>
													)}
												</Link>
											);
										})}
									</div>
								)}
							</section>
						)}
					</div>
				)}
			</main>
		</div>
	);
}
