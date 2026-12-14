"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { AppLayout } from "@/plugins/app-pages";

export default function Layout({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-dvh flex-col">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ep-border-subtle)] bg-[var(--ep-bg-canvas)] px-4 py-2 text-xs">
				<div className="flex items-center gap-2">
					<Link
						href="/drive"
						className="inline-flex items-center gap-1.5 rounded-[var(--ep-radius-ctl)] px-2.5 py-1.5 font-medium text-[var(--ep-ink)] hover:bg-[var(--ep-surface-1)]"
					>
						<img src={WORKSPACE_APP_ICONS.drive} alt="" className="h-4 w-4" />
						Můj disk
					</Link>
					<Link
						href="/shared-drives"
						className="inline-flex items-center gap-1.5 rounded-[var(--ep-radius-ctl)] px-2.5 py-1.5 font-medium text-[var(--ep-ink)] hover:bg-[var(--ep-surface-1)]"
					>
						<img src={WORKSPACE_APP_ICONS.sharedDrives} alt="" className="h-4 w-4" />
						Sdílené disky
					</Link>
				</div>
				<div className="flex items-center gap-2">
					<Link
						href="/shared-drives"
						className="ep-fab inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
					>
						+ Vytvořit sdílený disk
					</Link>
					<Link
						href="/editor"
						className="inline-flex items-center gap-1.5 rounded-[var(--ep-radius-ctl)] border border-[var(--ep-border-strong)] px-2.5 py-1.5 font-medium text-[var(--ep-ink)] hover:bg-[var(--ep-surface-1)]"
					>
						<img src={WORKSPACE_APP_ICONS.docs} alt="" className="h-4 w-4" />
						Nový dokument / tabulka
					</Link>
				</div>
			</div>
			<div className="min-h-0 flex-1">
				<AppLayout app="app-drive" layout="layout">{children}</AppLayout>
			</div>
		</div>
	);
}
