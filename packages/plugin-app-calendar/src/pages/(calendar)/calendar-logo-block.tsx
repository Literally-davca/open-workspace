"use client";

import { usePathname } from "next/navigation";
import { SidebarHeader } from "@mailflare/plugin-sdk/host/components/sidebar-header";
import { useSidebar } from "@mailflare/plugin-sdk/host/components/sidebar-state";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";

/**
 * Logo cell of the calendar header. Expanded, it ends 12px short of the left menu width plus the header gap, so the header controls start at the calendar's left edge (page padding + menu + gap). Collapsed, it shrinks to the toggle so the
 * header controls sit next to it and line up with the first day column (page padding plus the 64px hour gutter).
 * Booking shares this layout, so its header must say Booking (with the
 * booking icon), not Calendar.
 */
export function CalendarLogoBlock() {
	const { minimal } = useSidebar();
	const { t } = useLanguage();
	const booking = usePathname()?.startsWith("/booking") ?? false;
	return (
		<div className="hidden shrink-0 px-3 transition-[width] duration-200 ease-in-out motion-reduce:transition-none md:block [&>div]:mb-0" style={{ width: minimal ? "4rem" : "calc(var(--sidebar-width) + 0.75rem)" }}>
			{booking ? (
				<SidebarHeader href="/booking" icon="/icons/apps/booking.svg" label={t("module.booking")} />
			) : (
				<SidebarHeader href="/calendar" icon="/icons/apps/calendar.svg" label={t("module.calendar")} />
			)}
		</div>
	);
}
