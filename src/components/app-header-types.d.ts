import type { ReactNode } from "react";

export type AppHeaderProps = {
	/** Module icon (e.g. from WORKSPACE_APP_ICONS) shown beside the title. */
	icon?: string;
	/** Module name. Hidden on phones when a search slot is present, like the collapsed sidebar. */
	title?: ReactNode;
	/** Where the icon + title link to. Without it the brand is not a link. */
	href?: string;
	/** Custom brand node, replacing icon + title (e.g. installation branding, a mobile page title). */
	brand?: ReactNode;
	/** Slot before the brand: a menu toggle (MobileMenuButton, Keep/Chat toggles). */
	leading?: ReactNode;
	/**
	 * Context search slot: HeaderSearch for in-module search, HeaderPaletteSearch
	 * for the global command palette, or a portal target div (Drive/Calendar).
	 * Capped at max-w-3xl when a brand is shown; full width in sidebar layouts.
	 */
	search?: ReactNode;
	/** Extra classes for the search slot wrapper (e.g. Calendar's mobile wrap). */
	searchClassName?: string;
	/** Module actions between the search and the account controls. */
	actions?: ReactNode;
	/**
	 * Right-hand account controls. Defaults to WorkspaceAppControls
	 * (settings, apps menu, avatar); sidebar layouts pass their
	 * SettingsModal + assistant + MailboxSelector group instead.
	 * Pass false to hide them.
	 */
	controls?: ReactNode | false;
	/** Stick to the top while the page scrolls (standalone module pages). */
	sticky?: boolean;
	/** Horizontal page padding. Sidebar layouts turn it off and pad via className. */
	padded?: boolean;
	className?: string;
};

export type HeaderPaletteSearchProps = {
	/** Pill text; defaults to the workspace search placeholder. */
	placeholder?: string;
};
