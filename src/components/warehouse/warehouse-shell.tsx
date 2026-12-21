"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

const NAV_ITEMS: { href: string; labelEn: string; labelCs: string; group: "work" | "config" }[] = [
	{ href: "/warehouse", labelEn: "Overview & Alerts", labelCs: "Přehled & Alerty", group: "work" },
	{ href: "/warehouse/stock", labelEn: "Stock", labelCs: "Stav skladu", group: "work" },
	{ href: "/warehouse/movements", labelEn: "Movements", labelCs: "Pohyby", group: "work" },
	{ href: "/warehouse/transfers", labelEn: "Transfers", labelCs: "Převodky", group: "work" },
	{ href: "/warehouse/stocktakes", labelEn: "Stocktakes", labelCs: "Inventury", group: "work" },
	{ href: "/warehouse/items", labelEn: "Items & Barcodes", labelCs: "Položky & Kódy", group: "config" },
	{ href: "/warehouse/settings", labelEn: "Settings & CSV", labelCs: "Nastavení & CSV", group: "config" },
];

export function WarehouseShell({
	actions,
	children,
}: {
	actions?: ReactNode;
	children: ReactNode;
}) {
	const pathname = usePathname() ?? "/warehouse";
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const workItems = NAV_ITEMS.filter((item) => item.group === "work");
	const configItems = NAV_ITEMS.filter((item) => item.group === "config");

	const linkClass = (href: string) => {
		const active = href === "/warehouse" ? pathname === "/warehouse" : pathname === href || pathname.startsWith(`${href}/`);
		return `flex items-center rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
			active ? "bg-teal-600/12 text-teal-700 dark:text-teal-300" : "text-fg-secondary hover:bg-surface-muted hover:text-fg"
		}`;
	};

	return (
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader
				sticky
				icon={WORKSPACE_APP_ICONS.warehouse}
				title="OpenWarehouse"
				href="/warehouse"
				search={<HeaderPaletteSearch />}
				actions={actions}
			/>
			<div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
				<aside className="w-full shrink-0 lg:w-52">
					<nav aria-label="OpenWarehouse navigation" className="sticky top-20 space-y-4">
						<div className="space-y-1">
							{workItems.map((item) => (
								<Link key={item.href} href={item.href} className={linkClass(item.href)}>
									{isCs ? item.labelCs : item.labelEn}
								</Link>
							))}
						</div>
						<div className="border-t border-line pt-3">
							<div className="mb-1 px-3 text-[11px] font-semibold tracking-wide text-fg-muted uppercase">
								{isCs ? "Katalog & Správa" : "Catalog & Setup"}
							</div>
							{configItems.map((item) => (
								<Link key={item.href} href={item.href} className={linkClass(item.href)}>
									{isCs ? item.labelCs : item.labelEn}
								</Link>
							))}
						</div>
					</nav>
				</aside>
				<main className="min-w-0 flex-1 max-md:pb-24">{children}</main>
			</div>
		</div>
	);
}
