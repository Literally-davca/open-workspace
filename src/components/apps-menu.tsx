"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, HelpCircle, More01, Plus, Search, Settings2, Trash2, X } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { useDismissible } from "@/components/use-dismissible";
import { headerButtonClass } from "@/components/page-header-utils";
import { AppIcon, ToolbarButton } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { authFetch } from "@/lib/auth/client";
import type { MenuApp } from "@/lib/apps/availability-utils";
import type { TranslationKey } from "@/lib/i18n/types";
import {
	appCategoryForId,
	APPS_MENU_CATEGORIES,
	EMPTY_APPS_MENU_LAYOUT,
	sanitizeAppsMenuLayout,
	type AppsMenuLayout,
} from "@/lib/workspace/apps-menu-prefs";
import { useVisibleApps } from "@/plugins/use-visible-apps";
import type { AppsMenuProps } from "./mailbox-selector-types";

const FIRST_APPS: MenuApp[] = [
	{ id: "app-email", href: "/inbox", labelKey: "apps.email", icon: WORKSPACE_APP_ICONS.mail, menu: true, order: 10 },
	{ id: "app-calendar", href: "/calendar", labelKey: "account.calendar", icon: WORKSPACE_APP_ICONS.calendar, menu: true, order: 20 },
	{ id: "app-booking", href: "/booking", labelKey: "calendar.bookings", icon: WORKSPACE_APP_ICONS.booking, menu: true, order: 30 },
	{ id: "app-drive", href: "/drive", labelKey: "account.drive", icon: WORKSPACE_APP_ICONS.drive, menu: true, order: 40 },
	{ id: "app-docs", href: "/docs", labelKey: "apps.docs", icon: WORKSPACE_APP_ICONS.docs, menu: true, order: 42 },
	{ id: "app-sheets", href: "/sheets", labelKey: "apps.sheets", icon: WORKSPACE_APP_ICONS.sheets, menu: true, order: 44 },
	{ id: "app-slides", href: "/slides", labelKey: "apps.slides", icon: WORKSPACE_APP_ICONS.slides, menu: true, order: 46 },
	{ id: "app-contacts", href: "/contacts", labelKey: "navigation.contacts", icon: WORKSPACE_APP_ICONS.contacts, menu: true, order: 50 },
	{ id: "app-meet", href: "/meet", labelKey: "apps.meet", icon: WORKSPACE_APP_ICONS.meet, menu: true, order: 52 },
	{ id: "app-chat", href: "/chat", labelKey: "apps.chat", icon: WORKSPACE_APP_ICONS.chat, menu: true, order: 54 },
	{ id: "app-forms", href: "/forms", labelKey: "apps.forms", icon: WORKSPACE_APP_ICONS.forms, menu: true, order: 56 },
	{ id: "app-sites", href: "/sites", labelKey: "apps.sites", icon: WORKSPACE_APP_ICONS.sites, menu: true, order: 58 },
	{ id: "app-keep", href: "/keep", labelKey: "apps.keep", icon: WORKSPACE_APP_ICONS.keep, menu: true, order: 60 },
	{ id: "app-tasks", href: "/tasks", labelKey: "apps.tasks", icon: WORKSPACE_APP_ICONS.tasks, menu: true, order: 62 },
	{ id: "app-mind", href: "/mind", labelKey: "apps.mind", icon: WORKSPACE_APP_ICONS.mind, menu: true, order: 63 },
	{ id: "app-automate", href: "/automate", labelKey: "apps.automate", icon: WORKSPACE_APP_ICONS.automate, menu: true, order: 64 },
	{ id: "app-tables", href: "/tables", labelKey: "apps.tables", icon: WORKSPACE_APP_ICONS.tables, menu: true, order: 65 },
	{ id: "app-dashboards", href: "/dashboards", labelKey: "apps.dashboards", icon: WORKSPACE_APP_ICONS.dashboards, menu: true, order: 66 },
	{ id: "app-crm", href: "/crm", labelKey: "apps.crm", icon: WORKSPACE_APP_ICONS.crm, menu: true, order: 67 },
	{ id: "app-accounting", href: "/accounting", labelKey: "apps.accounting", icon: WORKSPACE_APP_ICONS.accounting, menu: true, order: 68 },
	{ id: "app-warehouse", href: "/warehouse", labelKey: "apps.warehouse", icon: WORKSPACE_APP_ICONS.warehouse, menu: true, order: 69 },
	{ id: "app-market", href: "/market", labelKey: "apps.market", icon: WORKSPACE_APP_ICONS.market, menu: true, order: 70 },
];

const MENU_WIDTH = 360;
const VIEWPORT_MARGIN = 16;

export function AppsMenu({ user }: AppsMenuProps) {
	const { t, locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [open, setOpen] = useState(false);
	const [editing, setEditing] = useState(false);
	const [search, setSearch] = useState("");
	const [newFolderName, setNewFolderName] = useState("");
	const [draggingId, setDraggingId] = useState<string | null>(null);
	const [layout, setLayout] = useState<AppsMenuLayout>(EMPTY_APPS_MENU_LAYOUT);
	const [layoutLoaded, setLayoutLoaded] = useState(false);
	const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	useDismissible(open, () => {
		setOpen(false);
		setEditing(false);
	}, ref, menuRef);

	const visible = useVisibleApps(user?.id);
	const rawItems: MenuApp[] = useMemo(
		() => (visible ?? FIRST_APPS.filter((app) => app.id === "app-drive" && user?.driveEnabled !== false)).filter((app) => app.menu),
		[visible, user?.driveEnabled],
	);

	useEffect(() => {
		if (!open || layoutLoaded || !user?.id) return;
		let active = true;
		authFetch("/api/profile/apps-menu", { cache: "no-store" })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as { layout?: unknown };
				if (active) {
					setLayout(sanitizeAppsMenuLayout(data.layout));
					setLayoutLoaded(true);
				}
			})
			.catch(() => {
				if (active) setLayoutLoaded(true);
			});
		return () => {
			active = false;
		};
	}, [open, layoutLoaded, user?.id]);

	const persistLayout = useCallback((next: AppsMenuLayout) => {
		setLayout(next);
		if (!user?.id) return;
		void authFetch("/api/profile/apps-menu", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ layout: next }),
		}).catch(() => {});
	}, [user?.id]);

	const resetLayout = useCallback(() => {
		setLayout(EMPTY_APPS_MENU_LAYOUT);
		if (!user?.id) return;
		void authFetch("/api/profile/apps-menu", { method: "DELETE" }).catch(() => {});
	}, [user?.id]);

	useEffect(() => {
		if (!open) return;
		const place = () => {
			const rect = ref.current?.getBoundingClientRect();
			if (!rect) return;
			const width = Math.min(MENU_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
			setPosition({
				top: rect.bottom + 8,
				left: Math.max(VIEWPORT_MARGIN, Math.min(rect.right - width, window.innerWidth - width - VIEWPORT_MARGIN)),
			});
		};
		place();
		window.addEventListener("resize", place);
		window.addEventListener("scroll", place, true);
		return () => {
			window.removeEventListener("resize", place);
			window.removeEventListener("scroll", place, true);
		};
	}, [open]);

	const orderedItems = useMemo(() => {
		if (layout.order.length === 0) return rawItems;
		const indexMap = new Map(layout.order.map((id, idx) => [id, idx]));
		return [...rawItems].sort((a, b) => {
			const ia = indexMap.get(a.id);
			const ib = indexMap.get(b.id);
			if (ia !== undefined && ib !== undefined) return ia - ib;
			if (ia !== undefined) return -1;
			if (ib !== undefined) return 1;
			return a.order - b.order;
		});
	}, [rawItems, layout.order]);

	const hiddenSet = useMemo(() => new Set(layout.hidden), [layout.hidden]);
	const pinnedSet = useMemo(() => new Set(layout.pinned), [layout.pinned]);
	const query = search.trim().toLowerCase();

	const matchesQuery = useCallback(
		(app: MenuApp) => {
			if (!query) return true;
			const label = t(app.labelKey as TranslationKey).toLowerCase();
			return label.includes(query) || app.id.toLowerCase().includes(query) || app.href.toLowerCase().includes(query);
		},
		[query, t],
	);

	const visibleFiltered = useMemo(
		() => orderedItems.filter((app) => matchesQuery(app) && (editing || query || !hiddenSet.has(app.id))),
		[orderedItems, matchesQuery, editing, query, hiddenSet],
	);

	const pinnedApps = useMemo(
		() => visibleFiltered.filter((app) => pinnedSet.has(app.id) && !hiddenSet.has(app.id)),
		[visibleFiltered, pinnedSet, hiddenSet],
	);

	const itemById = useMemo(() => new Map(orderedItems.map((app) => [app.id, app])), [orderedItems]);

	const togglePin = (appId: string) => {
		const nextPinned = pinnedSet.has(appId)
			? layout.pinned.filter((id) => id !== appId)
			: [...layout.pinned, appId];
		persistLayout({ ...layout, pinned: nextPinned });
	};

	const toggleHide = (appId: string) => {
		const nextHidden = hiddenSet.has(appId)
			? layout.hidden.filter((id) => id !== appId)
			: [...layout.hidden, appId];
		persistLayout({ ...layout, hidden: nextHidden });
	};

	const reorderApp = (fromId: string, toId: string) => {
		if (fromId === toId) return;
		const ids = orderedItems.map((a) => a.id);
		const fromIdx = ids.indexOf(fromId);
		const toIdx = ids.indexOf(toId);
		if (fromIdx < 0 || toIdx < 0) return;
		ids.splice(fromIdx, 1);
		ids.splice(toIdx, 0, fromId);
		persistLayout({ ...layout, order: ids });
	};

	const addFolder = () => {
		const name = newFolderName.trim();
		if (!name) return;
		const id = `fld_${Date.now().toString(36)}`;
		persistLayout({ ...layout, folders: [...layout.folders, { id, name, appIds: [] }] });
		setNewFolderName("");
	};

	const deleteFolder = (folderId: string) => {
		persistLayout({ ...layout, folders: layout.folders.filter((f) => f.id !== folderId) });
	};

	const toggleAppInFolder = (folderId: string, appId: string) => {
		persistLayout({
			...layout,
			folders: layout.folders.map((f) =>
				f.id !== folderId
					? f
					: {
						...f,
						appIds: f.appIds.includes(appId) ? f.appIds.filter((id) => id !== appId) : [...f.appIds, appId],
					},
			),
		});
	};

	const renderTile = (app: MenuApp) => {
		const label = t(app.labelKey as TranslationKey);
		const isHidden = hiddenSet.has(app.id);
		const isPinned = pinnedSet.has(app.id);
		return (
			<div
				key={app.id}
				draggable={editing}
				onDragStart={() => setDraggingId(app.id)}
				onDragOver={(e) => {
					if (editing) e.preventDefault();
				}}
				onDrop={() => {
					if (editing && draggingId) reorderApp(draggingId, app.id);
					setDraggingId(null);
				}}
				className={`group relative flex min-w-0 flex-col items-center rounded-lg px-1 pt-2.5 pb-3 text-center text-xs font-medium transition-[transform,background-color] duration-150 hover:bg-surface-muted ${
					isHidden ? "opacity-45" : "text-fg-body"
				}`}
			>
				{editing ? (
					<div className="mb-1 flex items-center gap-1">
						<button
							type="button"
							onClick={() => togglePin(app.id)}
							title={isPinned ? (isCs ? "Odepnout" : "Unpin") : (isCs ? "Připnout" : "Pin")}
							className={`rounded px-1.5 py-0.5 text-[10px] ${isPinned ? "bg-teal-600 text-white" : "border border-line text-fg-muted hover:text-fg"}`}
						>
							{isPinned ? "★" : "☆"}
						</button>
						<button
							type="button"
							onClick={() => toggleHide(app.id)}
							title={isHidden ? (isCs ? "Zobrazit" : "Show") : (isCs ? "Skrýt" : "Hide")}
							className="rounded border border-line px-1.5 py-0.5 text-[10px] text-fg-muted hover:text-fg"
						>
							{isHidden ? (isCs ? "Zobrazit" : "Show") : (isCs ? "Skrýt" : "Hide")}
						</button>
					</div>
				) : null}
				<Link
					href={app.href}
					onClick={() => {
						if (!editing) setOpen(false);
					}}
					title={label}
					className="flex w-full min-w-0 flex-col items-center active:scale-[0.97]"
				>
					<AppIcon src={app.icon} className="size-10" />
					<span className="mt-1 w-full min-w-0 max-w-full leading-tight [overflow-wrap:anywhere]">{label}</span>
				</Link>
			</div>
		);
	};

	const groupedCategories = useMemo(() => {
		return APPS_MENU_CATEGORIES.map((cat) => ({
			...cat,
			apps: visibleFiltered.filter(
				(app) => appCategoryForId(app.id) === cat.id && (!pinnedSet.has(app.id) || editing || Boolean(query)),
			),
		})).filter((cat) => cat.apps.length > 0);
	}, [visibleFiltered, pinnedSet, editing, query]);

	return (
		<div ref={ref} className="relative">
			<ToolbarButton label={t("account.openApps")} icon={<More01 strokeWidth={5} size={20} />} className={headerButtonClass} onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu" />
			{open && position && createPortal(
				<div
					ref={menuRef}
					role="menu"
					aria-label={t("account.openApps")}
					style={{ top: position.top, left: position.left }}
					className="ep-popover-in origin-top-right fixed z-[120] flex max-h-[calc(100dvh-5rem)] w-[360px] max-w-[calc(100vw-2rem)] flex-col rounded-2xl border border-line bg-surface p-2.5 shadow-2xl"
				>
					{/* Search + Customize header */}
					<div className="mb-2 flex items-center gap-1.5">
						<div className="relative flex-1">
							<Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-fg-muted" />
							<input
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								placeholder={isCs ? "Hledat aplikace…" : "Search apps…"}
								className="w-full rounded-full border border-line bg-canvas py-1.5 pr-7 pl-8 text-xs text-fg outline-none focus:border-teal-500"
							/>
							{search ? (
								<button
									type="button"
									onClick={() => setSearch("")}
									aria-label="Clear search"
									className="absolute top-1/2 right-2 -translate-y-1/2 text-fg-muted hover:text-fg"
								>
									<X size={12} />
								</button>
							) : null}
						</div>
						<button
							type="button"
							onClick={() => setEditing((v) => !v)}
							title={isCs ? "Upravit menu" : "Customize menu"}
							className={`flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors ${
								editing ? "border-teal-600 bg-teal-600 text-white" : "border-line bg-canvas text-fg-secondary hover:bg-surface-muted"
							}`}
						>
							<Settings2 size={14} />
							<span>{editing ? (isCs ? "Hotovo" : "Done") : (isCs ? "Upravit" : "Edit")}</span>
						</button>
					</div>

					{editing ? (
						<div className="mb-2 rounded-xl border border-line bg-canvas p-2 text-xs">
							<div className="flex items-center justify-between gap-2">
								<span className="text-fg-muted">{isCs ? "Přetahuj ikony, připínej nebo tvoř složky." : "Drag icons, pin, hide, or add folders."}</span>
								<button type="button" onClick={resetLayout} className="text-teal-600 hover:underline">
									{isCs ? "Obnovit výchozí" : "Reset"}
								</button>
							</div>
							<div className="mt-2 flex items-center gap-1.5">
								<input
									value={newFolderName}
									onChange={(e) => setNewFolderName(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") addFolder();
									}}
									placeholder={isCs ? "Nová složka (např. Obchod)" : "New folder (e.g. Sales)"}
									className="flex-1 rounded-lg border border-line bg-surface px-2 py-1 text-xs outline-none focus:border-teal-500"
								/>
								<button
									type="button"
									onClick={addFolder}
									className="flex items-center gap-1 rounded-lg bg-teal-600 px-2 py-1 text-xs font-medium text-white hover:bg-teal-700"
								>
									<Plus size={12} />
									{isCs ? "Přidat" : "Add"}
								</button>
							</div>
						</div>
					) : null}

					<div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pr-1">
						{/* Pinned apps */}
						{pinnedApps.length > 0 && !query ? (
							<div>
								<div className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">
									{isCs ? "Připnuté" : "Pinned"}
								</div>
								<div className="grid grid-cols-3 gap-1.5">{pinnedApps.map(renderTile)}</div>
							</div>
						) : null}

						{/* Custom user folders */}
						{layout.folders.length > 0 && !query ? (
							<div className="space-y-2">
								{layout.folders.map((folder) => {
									const folderApps = folder.appIds
										.map((id) => itemById.get(id))
										.filter((app): app is MenuApp => Boolean(app) && (editing || !hiddenSet.has(app!.id)));
									return (
										<div key={folder.id} className="rounded-xl border border-line bg-canvas/60 p-2">
											<div className="mb-1 flex items-center justify-between gap-2 px-1">
												<span className="text-[11px] font-semibold tracking-wide text-fg-secondary uppercase">
													{folder.name}
												</span>
												{editing ? (
													<button
														type="button"
														onClick={() => deleteFolder(folder.id)}
														className="text-fg-muted hover:text-red-600"
														title={isCs ? "Smazat složku" : "Delete folder"}
													>
														<Trash2 size={12} />
													</button>
												) : null}
											</div>
											{folderApps.length > 0 ? (
												<div className="grid grid-cols-3 gap-1.5">{folderApps.map(renderTile)}</div>
											) : (
												<p className="px-1 py-1 text-[11px] text-fg-muted">
													{isCs ? "Prázdná složka" : "Empty folder"}
												</p>
											)}
											{editing ? (
												<div className="mt-1.5 flex flex-wrap gap-1 border-t border-line pt-1.5">
													{orderedItems.map((app) => {
														const active = folder.appIds.includes(app.id);
														return (
															<button
																key={app.id}
																type="button"
																onClick={() => toggleAppInFolder(folder.id, app.id)}
																className={`rounded-full px-2 py-0.5 text-[10px] ${
																	active ? "bg-teal-600 text-white" : "border border-line text-fg-muted hover:text-fg"
																}`}
															>
																{t(app.labelKey as TranslationKey)}
															</button>
														);
													})}
												</div>
											) : null}
										</div>
									);
								})}
							</div>
						) : null}

						{/* Default categorized apps */}
						{groupedCategories.map((cat) => (
							<div key={cat.id}>
								<div className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">
									{isCs ? cat.labelCs : cat.labelEn}
								</div>
								<div className="grid grid-cols-3 gap-1.5">{cat.apps.map(renderTile)}</div>
							</div>
						))}
					</div>

					<hr className="my-2 shrink-0 border-line" />
					<a
						href="https://github.com/Literally-davca/open-workspace/issues"
						target="_blank"
						rel="noopener noreferrer"
						onClick={() => setOpen(false)}
						className="flex items-center gap-3 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium text-fg-body transition-colors hover:bg-surface-muted"
					>
						<HelpCircle size={18} className="text-fg-secondary" />
						{t("account.support")}
						<ArrowRight size={16} aria-hidden="true" className="ml-auto text-fg-muted rtl:rotate-180" />
					</a>
				</div>,
				document.body,
			)}
		</div>
	);
}
