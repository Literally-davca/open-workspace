"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
	{ id: "app-sites", href: "/sites", labelKey: "apps.sites", icon: WORKSPACE_APP_ICONS.sites, menu: true, order: 58 },
	{ id: "app-keep", href: "/keep", labelKey: "apps.keep", icon: WORKSPACE_APP_ICONS.keep, menu: true, order: 60 },
	{ id: "app-tasks", href: "/tasks", labelKey: "apps.tasks", icon: WORKSPACE_APP_ICONS.tasks, menu: true, order: 62 },
	{ id: "app-mind", href: "/mind", labelKey: "apps.mind", icon: WORKSPACE_APP_ICONS.mind, menu: true, order: 63 },
	{ id: "app-automate", href: "/automate", labelKey: "apps.automate", icon: WORKSPACE_APP_ICONS.automate, menu: true, order: 64 },
	{ id: "app-tables", href: "/tables", labelKey: "apps.tables", icon: WORKSPACE_APP_ICONS.tables, menu: true, order: 65 },
	{ id: "app-dashboards", href: "/dashboards", labelKey: "apps.dashboards", icon: WORKSPACE_APP_ICONS.dashboards, menu: true, order: 66 },
	{ id: "app-crm", href: "/crm", labelKey: "apps.crm", icon: WORKSPACE_APP_ICONS.crm, menu: true, order: 66 },
	{ id: "app-accounting", href: "/accounting", labelKey: "apps.accounting", icon: WORKSPACE_APP_ICONS.accounting, menu: true, order: 66 },
	{ id: "app-warehouse", href: "/warehouse", labelKey: "apps.warehouse", icon: WORKSPACE_APP_ICONS.warehouse, menu: true, order: 66 },
	{ id: "app-market", href: "/market", labelKey: "apps.market", icon: WORKSPACE_APP_ICONS.market, menu: true, order: 69 },
];

const MENU_WIDTH = 320;
const VIEWPORT_MARGIN = 16;

export function AppsMenu({ user }: AppsMenuProps) {
	const { t } = useLanguage();
	const [open, setOpen] = useState(false);
	const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	useDismissible(open, () => setOpen(false), ref, menuRef);

	const visible = useVisibleApps(user?.id);
	// Until the server responds with enabled modules, default to Drive only (matching defaultEnabledModulesMap).
	const items: MenuApp[] = visible ?? FIRST_APPS.filter((app) => app.id === "app-drive" && user?.driveEnabled !== false);

	// The panel is portalled to <body> and fixed-positioned from the button:
	// rendered in place it was clipped by overflow-hidden layout shells and
	// painted under the fixed right rail, cutting off its right/bottom edge.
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

	return (
		<div ref={ref} className="relative">
			<ToolbarButton label={t("account.openApps")} icon={<More01 strokeWidth={5} size={20} />} className={headerButtonClass} onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu" />
			{open && position && createPortal(
				<div
					ref={menuRef}
					role="menu"
					aria-label={t("account.openApps")}
					style={{ top: position.top, left: position.left }}
					className="ep-popover-in origin-top-right fixed z-[120] flex max-h-[calc(100dvh-5rem)] w-80 max-w-[calc(100vw-2rem)] flex-col rounded-2xl border border-line bg-surface p-2 shadow-2xl"
				>
					<div className="grid min-h-0 grid-cols-3 gap-2 overflow-y-auto overscroll-contain pr-1">
						{items.filter((app) => app.menu).map(({ href, labelKey, icon }) => (
							<Link
								key={href}
								href={href}
								onClick={() => setOpen(false)}
								title={t(labelKey as TranslationKey)}
								className="flex min-w-0 flex-col items-center rounded-lg px-1 pt-3 pb-4 text-center text-xs font-medium text-fg-body transition-[transform,background-color] duration-150 ease-[var(--ep-ease-out)] hover:bg-surface-muted active:scale-[0.97]"
							>
								<AppIcon src={icon} className="size-12" />
								<span className="mt-1 w-full min-w-0 max-w-full leading-tight [overflow-wrap:anywhere]">{t(labelKey as TranslationKey)}</span>
							</Link>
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
