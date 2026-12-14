"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { ArrowRight, HelpCircle, More01 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { useDismissible } from "@/components/use-dismissible";
import { headerButtonClass } from "@/components/page-header-utils";
import { AppIcon, ToolbarButton } from "@/design-system";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import type { MenuApp } from "@/lib/apps/availability-utils";
import type { TranslationKey } from "@/lib/i18n/types";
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
	{ id: "app-keep", href: "/keep", labelKey: "apps.keep", icon: WORKSPACE_APP_ICONS.keep, menu: true, order: 60 },
	{ id: "app-tasks", href: "/tasks", labelKey: "apps.tasks", icon: WORKSPACE_APP_ICONS.tasks, menu: true, order: 62 },
];

export function AppsMenu({ user }: AppsMenuProps) {
	const { t } = useLanguage();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useDismissible(open, () => setOpen(false), ref);

	const visible = useVisibleApps(user?.id);
	// Every app registers its own entry (link, name, icon, order in its package.json), and the installation sends the
	// ones that are on for this account. Until that answer arrives the menu shows the five apps it always had.
	const items: MenuApp[] = visible ?? FIRST_APPS.filter((app) => (app.id === "app-calendar" || app.id === "app-booking" ? user?.calendarEnabled !== false : app.id === "app-drive" || app.id === "app-docs" || app.id === "app-sheets" || app.id === "app-slides" ? user?.driveEnabled !== false : true));

	return (
		<div ref={ref} className="relative">
			<ToolbarButton label={t("account.openApps")} icon={<More01 strokeWidth={5} size={20} />} className={headerButtonClass} onClick={() => setOpen((value) => !value)} aria-expanded={open} />
			{open && (
				<div className="ep-popover-in origin-top-right absolute right-0 top-12 z-90 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-surface p-2 shadow-2xl">
					<div className="grid grid-cols-3 gap-2">
						{items.filter((app) => app.menu).map(({ href, labelKey, icon }) => (
							<Link
								key={href}
								href={href}
								onClick={() => setOpen(false)}
								className="flex flex-col items-center rounded-lg px-1 pt-3 pb-4 text-center text-xs font-medium text-fg-body transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted active:scale-[0.97]"
							>
								<AppIcon src={icon} className="size-12" />
								<span className="mt-1 truncate max-w-full">{t(labelKey as TranslationKey)}</span>
							</Link>
						))}
					</div>
					<hr className="my-2 border-line" />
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
				</div>
			)}
		</div>
	);
}
