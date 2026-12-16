"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Select, DateField } from "@/design-system";
import type { TranslationKey } from "@/lib/i18n/types";
import { authFetch } from "@/lib/auth/client";
import type { DriveTypeFilter, SearchScope } from "@/lib/workspace/search-query";
import { useVisibleApps } from "@/plugins/use-visible-apps";

type SearchResultItem = {
	id: string;
	category: "mail" | "drive" | "calendar" | "contacts" | "keep" | "tasks" | "forms";
	title: string;
	subtitle: string;
	href: string;
	icon: string;
	timestamp?: string;
	badge?: string;
};

type QuickAction = {
	id: string;
	appId: string;
	title: string;
	subtitle: string;
	icon: string;
	run: () => void | Promise<void>;
};

const SCOPES: { id: SearchScope; labelKey: TranslationKey; appId?: string }[] = [
	{ id: "all", labelKey: "workspace.palette.all" },
	{ id: "mail", labelKey: "apps.email" },
	{ id: "drive", labelKey: "workspace.palette.openDrive" },
	{ id: "calendar", labelKey: "workspace.palette.openCal" },
	{ id: "contacts", labelKey: "workspace.palette.openContacts" },
	{ id: "keep", labelKey: "apps.keep", appId: "app-keep" },
	{ id: "tasks", labelKey: "apps.tasks", appId: "app-tasks" },
	{ id: "forms", labelKey: "apps.forms", appId: "app-forms" },
];

export function GlobalCommandPalette() {
	const { t, locale } = useLanguage();
	const router = useRouter();
	const visibleApps = useVisibleApps();
	const enabledAppIds = useMemo(() => (visibleApps ? new Set(visibleApps.map((a) => a.id)) : null), [visibleApps]);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<SearchScope>("all");
	const [fromFilter, setFromFilter] = useState("");
	const [afterDate, setAfterDate] = useState("");
	const [beforeDate, setBeforeDate] = useState("");
	const [unreadOnly, setUnreadOnly] = useState(false);
	const [driveType, setDriveType] = useState<DriveTypeFilter | "">("");
	const [results, setResults] = useState<SearchResultItem[]>([]);
	const [loading, setLoading] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);
	const [dissolving, setDissolving] = useState(false);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const dissolveTimerRef = useRef<number | null>(null);

	const clearQueryWithDissolve = useCallback(() => {
		if (!query) return;
		if (dissolveTimerRef.current) window.clearTimeout(dissolveTimerRef.current);
		setDissolving(true);
		dissolveTimerRef.current = window.setTimeout(() => {
			setQuery("");
			setDissolving(false);
			inputRef.current?.focus();
		}, 140);
	}, [query]);

	useEffect(() => {
		return () => {
			if (dissolveTimerRef.current) window.clearTimeout(dissolveTimerRef.current);
		};
	}, []);

	// Ctrl+K / Cmd+K ALWAYS wins globally across Workspace, including inside editors.
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				e.stopPropagation();
				setOpen((prev) => !prev);
				return;
			}
			if (e.key === "Escape" && open) {
				e.preventDefault();
				setOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [open]);

	useEffect(() => {
		if (open) {
			setTimeout(() => inputRef.current?.focus(), 20);
		}
	}, [open]);

	const createAndOpen = useCallback(
		async (kind: "doc" | "sheet" | "slide") => {
			setOpen(false);
			const res = await authFetch("/api/workspace/files", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ kind }),
			});
			const data = (await res.json().catch(() => ({}))) as { file?: { url: string } };
			if (res.ok && data.file?.url) router.push(data.file.url);
		},
		[router],
	);

	const quickActions: QuickAction[] = useMemo(() => {
		const all: QuickAction[] = [
			{ id: "act-doc", appId: "app-docs", title: t("workspace.palette.newDocument"), subtitle: t("workspace.palette.newDocumentHint"), icon: "/icons/apps/docs.svg", run: () => createAndOpen("doc") },
			{ id: "act-sheet", appId: "app-sheets", title: t("workspace.palette.newSpreadsheet"), subtitle: t("workspace.palette.newSpreadsheetHint"), icon: "/icons/apps/sheets.svg", run: () => createAndOpen("sheet") },
			{ id: "act-slide", appId: "app-slides", title: t("workspace.palette.newPresentation"), subtitle: t("workspace.palette.newPresentationHint"), icon: "/icons/apps/slides.svg", run: () => createAndOpen("slide") },
			{ id: "act-mail", appId: "app-email", title: t("workspace.palette.composeEmail"), subtitle: t("workspace.palette.composeEmailHint"), icon: "/icons/apps/mail.svg", run: () => { setOpen(false); router.push("/compose"); } },
			{ id: "act-drive", appId: "app-drive", title: t("workspace.palette.openDriveAction"), subtitle: t("workspace.palette.openDriveHint"), icon: "/icons/apps/drive.svg", run: () => { setOpen(false); router.push("/drive"); } },
			{ id: "act-cal", appId: "app-calendar", title: t("workspace.palette.openCalendar"), subtitle: t("workspace.palette.openCalendarHint"), icon: "/icons/apps/calendar.svg", run: () => { setOpen(false); router.push("/calendar"); } },
			{ id: "act-contacts", appId: "app-contacts", title: t("workspace.palette.openContactsAction"), subtitle: t("workspace.palette.openContactsHint"), icon: "/icons/apps/contacts.svg", run: () => { setOpen(false); router.push("/contacts"); } },
		];
		if (!enabledAppIds) return all.filter((a) => a.appId === "app-drive");
		return all.filter((a) => enabledAppIds.has(a.appId));
	}, [createAndOpen, enabledAppIds, router, t]);

	const filteredActions = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return quickActions;
		return quickActions.filter((a) => a.title.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q));
	}, [query, quickActions]);

	useEffect(() => {
		if (!open) return;
		const hasFilter = Boolean(query.trim() || fromFilter.trim() || afterDate || beforeDate || unreadOnly || driveType);
		if (!hasFilter) {
			setResults([]);
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		const timer = setTimeout(async () => {
			try {
				const params = new URLSearchParams();
				if (query.trim()) params.set("q", query.trim());
				params.set("scope", scope);
				if (fromFilter.trim()) params.set("from", fromFilter.trim());
				if (afterDate) params.set("after", afterDate);
				if (beforeDate) params.set("before", beforeDate);
				if (unreadOnly) params.set("unread", "1");
				if (driveType) params.set("type", driveType);
				const res = await authFetch(`/api/workspace/search?${params.toString()}`, { redirectOnUnauthorized: false });
				if (!cancelled && res.ok) {
					const data = (await res.json()) as { results?: SearchResultItem[] };
					setResults(data.results ?? []);
					setActiveIndex(0);
				}
			} finally {
				if (!cancelled) setLoading(false);
			}
		}, 180);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [open, query, scope, fromFilter, afterDate, beforeDate, unreadOnly, driveType]);

	const totalItems = results.length + filteredActions.length;

	function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === "ArrowDown") {
			e.preventDefault();
			setActiveIndex((prev) => (totalItems ? (prev + 1) % totalItems : 0));
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setActiveIndex((prev) => (totalItems ? (prev - 1 + totalItems) % totalItems : 0));
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (activeIndex < results.length) {
				const item = results[activeIndex];
				if (item) {
					setOpen(false);
					router.push(item.href);
				}
			} else {
				const action = filteredActions[activeIndex - results.length];
				if (action) void action.run();
			}
		}
	}

	if (!open) return null;

	return (
		<div
			className="fixed inset-0 z-[400] flex items-start justify-center bg-black/45 px-4 pt-[10svh] backdrop-blur-[1px]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) setOpen(false);
			}}
		>
			<div className="ep-palette-in w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--ep-border-strong)] bg-white shadow-2xl">
				<div className="flex items-center gap-3 border-b border-neutral-200 px-4 py-3">
					<Search size={18} className="shrink-0 text-neutral-400" />
					<input
						ref={inputRef}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={onInputKeyDown}
						data-dissolving={dissolving ? "true" : "false"}
						placeholder={t("workspace.palette.searchPlaceholder")}
						className="ep-input-dissolvable min-w-0 flex-1 bg-transparent text-sm text-neutral-900 outline-none placeholder:text-neutral-400"
					/>
					<button
						type="button"
						onClick={clearQueryWithDissolve}
						tabIndex={query && !dissolving ? 0 : -1}
						aria-hidden={!query || dissolving}
						aria-label={t("workspace.palette.clearQuery")}
						className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium text-neutral-500 transition-[opacity,transform,background-color] duration-120 ease-[var(--ep-ease-exit)] hover:bg-neutral-100 hover:text-neutral-800 active:scale-[0.95] ${
							query && !dissolving ? "scale-100 opacity-100" : "pointer-events-none scale-85 opacity-0"
						}`}
					>
						{t("workspace.palette.clear")}
					</button>
					<button type="button" onClick={() => setOpen(false)} className="rounded-full p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700" aria-label={t("workspace.palette.closeSearch")}>
						<X size={16} />
					</button>
				</div>

				<div className="flex flex-wrap items-center gap-1.5 border-b border-neutral-100 bg-neutral-50/70 px-4 py-2">
					{SCOPES.filter((s) => !s.appId || !enabledAppIds || enabledAppIds.has(s.appId)).map((s) => (
						<button
							key={s.id}
							type="button"
							onClick={() => setScope(s.id)}
							className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition-[transform,background-color,color] duration-150 ease-[var(--ep-ease-out)] active:scale-[0.97] ${
								scope === s.id ? "bg-blue-600 text-white" : "bg-white text-neutral-600 hover:bg-neutral-200/70"
							}`}
						>
							{t(s.labelKey)}
						</button>
					))}
				</div>

				<div className="flex flex-wrap items-center gap-2 border-b border-neutral-100 px-4 py-2 text-xs text-neutral-600">
					{(scope === "all" || scope === "mail") && (
						<>
							<button
								type="button"
								onClick={() => setUnreadOnly((v) => !v)}
								className={`rounded-full border px-2.5 py-1 font-medium ${unreadOnly ? "border-blue-500 bg-blue-50 text-blue-700" : "border-neutral-200 hover:bg-neutral-100"}`}
							>
								{t("workspace.palette.unread")}
							</button>
							<input
								value={fromFilter}
								onChange={(e) => setFromFilter(e.target.value)}
								placeholder={t("workspace.palette.fromPlaceholder")}
								className="w-32 rounded-full border border-neutral-200 px-2.5 py-1 outline-none focus:border-blue-500"
							/>
						</>
					)}
					{(scope === "all" || scope === "drive") && (
						<Select
							value={driveType}
							onChange={(e) => setDriveType(e.target.value as DriveTypeFilter | "")}
							containerClassName="rounded-full bg-white" className="py-1"
						>
							<option value="">{t("workspace.palette.anyFileType")}</option>
							<option value="doc">{t("apps.docs")}</option>
							<option value="sheet">{t("apps.sheets")}</option>
							<option value="slide">{t("apps.slides")}</option>
							<option value="folder">{t("workspace.palette.folders")}</option>
							<option value="pdf">PDF</option>
							<option value="image">{t("workspace.palette.images")}</option>
						</Select>
					)}
					{(scope === "all" || scope === "mail" || scope === "drive" || scope === "calendar") && (
						<>
							<span className="inline-flex items-center gap-1">
								<span className="text-neutral-400">{t("workspace.palette.fromDate")}</span>
								<DateField
									value={afterDate}
									onChange={(e) => setAfterDate(e.target.value)}
									aria-label={t("workspace.palette.fromDate")}
									containerClassName="w-auto" className="h-7 rounded-full px-2.5 text-xs"
								/>
							</span>
							<span className="inline-flex items-center gap-1">
								<span className="text-neutral-400">{t("workspace.palette.toDate")}</span>
								<DateField
									value={beforeDate}
									onChange={(e) => setBeforeDate(e.target.value)}
									aria-label={t("workspace.palette.toDate")}
									containerClassName="w-auto" className="h-7 rounded-full px-2.5 text-xs"
								/>
							</span>
						</>
					)}
				</div>

				<div className="max-h-[55dvh] overflow-y-auto p-2">
					{loading && <p className="px-3 py-4 text-xs text-neutral-500">{t("workspace.palette.searching")}</p>}

					{!loading && results.length > 0 && (
						<div className="mb-2">
							<p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{t("workspace.palette.results")}</p>
							{results.map((item, idx) => (
								<button
									key={item.id}
									type="button"
									onClick={() => {
										setOpen(false);
										router.push(item.href);
									}}
									className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
										activeIndex === idx ? "bg-blue-50 text-blue-950" : "hover:bg-neutral-100"
									}`}
								>
									<img src={item.icon} alt="" className="h-5 w-5 shrink-0" />
									<div className="min-w-0 flex-1">
										<p className="truncate font-medium text-neutral-900">{item.title}</p>
										<p className="truncate text-xs text-neutral-500">{item.subtitle}</p>
									</div>
									{item.badge && (
										<span className="shrink-0 rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600">
											{item.badge}
										</span>
									)}
									{item.timestamp && (
										<span className="shrink-0 text-[11px] text-neutral-400">
											{new Date(item.timestamp).toLocaleDateString(locale)}
										</span>
									)}
								</button>
							))}
						</div>
					)}

					{filteredActions.length > 0 && (
						<div>
							<p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">{t("workspace.palette.quickActions")}</p>
							{filteredActions.map((act, idx) => {
								const globalIdx = results.length + idx;
								return (
									<button
										key={act.id}
										type="button"
										onClick={() => void act.run()}
										className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
											activeIndex === globalIdx ? "bg-blue-50 text-blue-950" : "hover:bg-neutral-100"
										}`}
									>
										<img src={act.icon} alt="" className="h-5 w-5 shrink-0" />
										<div className="min-w-0 flex-1">
											<p className="truncate font-medium text-neutral-900">{act.title}</p>
											<p className="truncate text-xs text-neutral-500">{act.subtitle}</p>
										</div>
									</button>
								);
							})}
						</div>
					)}

					{!loading && results.length === 0 && filteredActions.length === 0 && (
						<p className="px-3 py-6 text-center text-sm text-neutral-500">{t("workspace.palette.noResults")}</p>
					)}
				</div>
			</div>
		</div>
	);
}
