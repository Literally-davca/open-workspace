"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { matchesPageSearch } from "@/components/admin-search-utils";
import { FileText, Puzzle, Bot, Download, HelpCircle, Inbox, KeyRound, LockKeyhole, Mail, Monitor, Palette, Route, Search, ShieldCheck, Sparkles, Upload, UserRound } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Input } from "@/design-system";
import { useCurrentUser } from "@/hooks/use-current-user";
import { cn } from "@/lib/utils";
import { isActiveSettingsPath, settingsNavSections } from "./settings-nav-utils";
import { usePluginSettingsPages } from "@/plugins/plugin-slot";
import { useVisibleApps } from "@/plugins/use-visible-apps";

const ICONS: Record<string, typeof Search> = {
	"/settings/appearance": Palette,
	"/settings/inbox": Inbox,
	"/settings/account": UserRound,
	"/settings/security": ShieldCheck,
	"/settings/api-keys": KeyRound,
	"/settings/app-passwords": LockKeyhole,
	"/settings/mcp-credentials": Bot,
	"/settings/ai-memory": Sparkles,
	"/settings/documents": FileText,
	"/settings/desktop": Monitor,
	"/settings/rules": Route,
	"/settings/mailboxes": Mail,
	"/settings/import": Upload,
	"/settings/export": Download,
};

export function SettingsNav({ section: activeSection, getHref, query, onQueryChange, account }: { section: string; getHref: (section: string) => string; query: string; onQueryChange: (query: string) => void; account?: ReactNode }) {
	const { t, locale } = useLanguage();
	const user = useCurrentUser();
	const canManageMailboxes = user?.canManageMailboxes === true;
	const visibleApps = useVisibleApps();
	const enabledAppIds = visibleApps ? new Set(visibleApps.map((a) => a.id)) : null;
	const mailEnabled = enabledAppIds ? enabledAppIds.has("app-email") : true;

	const isAppAllowed = (requiredAppId?: string) => {
		if (!requiredAppId || !enabledAppIds) return true;
		return enabledAppIds.has(requiredAppId);
	};

	const pluginPages = usePluginSettingsPages().filter((page) => {
		// Hide email-related plugins when Mail module is disabled
		if (page.id.startsWith("email-") && !mailEnabled) return false;
		if (page.id === "app-calls") return false;
		return page.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
	});

	const sectionLabel = (section: (typeof settingsNavSections)[number]) =>
		section.labelKey ? t(section.labelKey) : locale === "cs" ? section.labelFallback?.cs ?? section.id : section.labelFallback?.en ?? section.id;

	const sections = settingsNavSections
		.filter((section) => isAppAllowed(section.requiredAppId))
		.map((section) => ({
			...section,
			label: sectionLabel(section),
			items: section.items.filter(
				(item) =>
					isAppAllowed(item.requiredAppId) &&
					(!item.requiresMailboxAccess || canManageMailboxes) &&
					matchesPageSearch(query, item.searchPrefixes, [t(item.labelKey), sectionLabel(section)], t),
			),
		}))
		.filter((section) => section.items.length > 0);

	return (
		<div className="flex min-h-0 shrink-0 flex-col md:h-full md:w-56 md:pt-4">
			<div className="relative pl-4 pr-14 pt-3 md:pl-7 md:pr-4 md:pt-0">
				<Search aria-hidden="true" className="pointer-events-none absolute left-7 md:left-10 top-1/2 mt-1.5 h-4 w-4 -translate-y-1/2 text-fg-muted md:mt-0" />
				<Input type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} aria-label={t("admin.search")} placeholder={t("common.search")} className="pl-9" />
			</div>
			<div className="flex min-h-0 items-center md:min-h-0 md:flex-1 md:flex-col md:items-stretch">
			<div className="flex min-h-0 min-w-0 flex-1 gap-4 overflow-x-auto py-3 pl-4 pr-2 [scrollbar-gutter:stable] md:min-h-0 md:flex-1 md:flex-col md:gap-7 md:overflow-x-hidden md:overflow-y-auto md:px-4 md:pb-6 md:pt-6">
				{sections.map((section) => (
					<div key={section.id} className="shrink-0 md:space-y-3">
						<h2 className="hidden px-3 text-xs font-semibold uppercase tracking-wide text-fg-muted md:block">
							{section.label}
						</h2>
						<nav aria-label={section.label} className="flex gap-px md:flex-col">
							{section.items.map((item) => {
								const active = isActiveSettingsPath(`/settings/${activeSection}`, item.href);
								const Icon = ICONS[item.href];
								return (
									<Link
										key={item.href}
										href={getHref(item.href.replace("/settings/", ""))}
										replace
										scroll={false}
										aria-current={active ? "page" : undefined}
										className={cn(
											"flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
											active ? "bg-accent-selected font-semibold" : "hover:bg-surface-muted",
										)}
									>
										<Icon aria-hidden="true" weight={active ? "fill" : undefined} className="h-4 w-4 shrink-0" />
										{t(item.labelKey)}
									</Link>
								);
							})}
						</nav>
					</div>
				))}
				{pluginPages.length > 0 && (
					<div className="shrink-0 md:space-y-3">
						<h2 className="hidden px-3 text-sm font-semibold text-fg-muted md:block">{t("admin.nav.plugins")}</h2>
						<nav aria-label={t("admin.nav.plugins")} className="flex gap-px md:flex-col">
							{pluginPages.map((page) => {
								const active = activeSection === `plugins/${page.id}`;
								return (
									<Link
										key={page.id}
										href={getHref(`plugins/${page.id}`)}
										replace
										scroll={false}
										aria-current={active ? "page" : undefined}
										className={cn(
											"flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors",
											active ? "bg-accent-selected font-semibold" : "hover:bg-surface-muted",
										)}
									>
										<Puzzle aria-hidden="true" weight={active ? "fill" : undefined} className="h-4 w-4 shrink-0" />
										{page.title}
									</Link>
								);
							})}
						</nav>
					</div>
				)}
			</div>
			</div>
			<div className="shrink-0 px-4 pb-1 md:pt-2">
				<Link href="/help" className="flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors hover:bg-surface-muted">
					<HelpCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
					{t("help.title")}
				</Link>
			</div>
			<div className="shrink-0 px-4 pb-3 md:pb-4 md:pt-2">{account}</div>
		</div>
	);
}
