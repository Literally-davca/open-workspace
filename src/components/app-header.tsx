"use client";

import Link from "next/link";
import clsx from "clsx";
import { Search } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import type { AppHeaderProps, HeaderPaletteSearchProps } from "./app-header-types";

/**
 * The one app header, modelled on Mail/Drive: a 64px bar on the shell
 * background, module icon + name, a pill search, module actions, then
 * settings / apps menu / avatar on the right. In sidebar layouts
 * (Mail, Drive, Calendar, Admin) the brand lives in the sidebar instead, so
 * the header starts with the mobile menu button and a full-width search,
 * and the white rounded-t content panel below separates it from the page.
 * Standalone mini-service pages have no such panel — header and content
 * share the canvas colour — so they pass `sticky`/`separated` and get the
 * same bottom edge the editor/craft headers use (border + soft shadow).
 * Colours come from design tokens, so dark mode follows the theme.
 */
export function AppHeader({ icon, title, href, brand, leading, search, searchClassName, actions, controls, sticky, separated, padded = true, className }: AppHeaderProps) {
	const showEdge = sticky || separated;
	const hasBrand = brand !== undefined || title !== undefined || icon !== undefined;
	const brandContent = brand ?? (hasBrand ? (
		<>
			{icon && <img src={icon} alt="" className="h-8 w-8 shrink-0" />}
			{title !== undefined && (
				<span className={clsx("truncate text-lg font-semibold tracking-tight text-fg", search !== undefined && "max-sm:hidden")}>{title}</span>
			)}
		</>
	) : null);

	return (
		<header
			className={clsx(
				"flex h-16 w-full shrink-0 items-center gap-3 text-sm",
				padded && "px-4 sm:px-6",
				sticky && "sticky top-0 z-20",
				// Opaque shell background (no backdrop-blur: that would become the
				// containing block for fixed overlays opened from header actions,
				// e.g. the Overview "New" menu backdrop, and clip them to the bar).
				showEdge && "border-b border-line bg-canvas shadow-[0_1px_6px_rgba(60,64,67,0.08)] transition-[padding-right,border-color,box-shadow] duration-200 ease-[var(--ep-ease-out)] motion-reduce:transition-none",
				className,
			)}
		>
			{leading}
			{brandContent !== null && (href ? (
				<Link href={href} className="flex min-w-0 items-center gap-2.5">
					{brandContent}
				</Link>
			) : (
				<div className="flex min-w-0 items-center gap-2.5">{brandContent}</div>
			))}
			{search !== undefined && (
				<div className={clsx("flex min-w-0 flex-1 items-center", (icon !== undefined || title !== undefined) && "mr-auto max-w-3xl", searchClassName)}>{search}</div>
			)}
			{actions !== undefined && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
			{controls === undefined ? <WorkspaceAppControls /> : controls}
		</header>
	);
}

/** Opens the global command palette (mounted in the root layout, Ctrl/Cmd+K). */
export function openCommandPalette() {
	window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
}

/**
 * Search pill that opens the global command palette, for modules without
 * their own header search. Same shape as HeaderSearch: a full pill on
 * desktop, collapsing to a search icon on phones.
 */
export function HeaderPaletteSearch({ placeholder }: HeaderPaletteSearchProps) {
	const { t } = useLanguage();
	return (
		<div className="flex min-w-0 flex-1 items-center max-md:justify-end">
			<button
				type="button"
				onClick={openCommandPalette}
				aria-label={t("search.openPalette")}
				className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-fg-secondary transition-colors hover:bg-surface-strong focus-visible:ring-2 focus-visible:ring-blue-500/30 md:h-12 md:w-full md:justify-start md:gap-2.5 md:bg-accent-surface md:px-4 md:hover:bg-accent-surface"
			>
				<Search className="h-5 w-5 shrink-0" />
				<span className="truncate text-[15px] text-fg-muted max-md:hidden">{placeholder ?? t("workspace.searchPlaceholder")}</span>
				<kbd className="ml-auto hidden rounded bg-surface px-2 py-0.5 text-xs font-medium text-fg-muted shadow-xs lg:inline">Ctrl K</kbd>
			</button>
		</div>
	);
}
