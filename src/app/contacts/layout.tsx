"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { AppToaster } from "@/components/app-toaster";
import { ComposeProvider } from "@/components/compose/compose-context";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { useVisibleApps } from "@/plugins/use-visible-apps";

export default function ContactsLayout({ children }: { children: ReactNode }) {
	const { t } = useLanguage();
	const visibleApps = useVisibleApps();
	const mailOn = visibleApps?.some((app) => app.id === "app-email") ?? false;
	return (
		<MailboxProvider>
			<ComposeProvider>
				<div className="flex min-h-dvh flex-col bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
					<AppHeader
						sticky
						icon={WORKSPACE_APP_ICONS.contacts}
						title={t("navigation.contacts")}
						href="/contacts"
						search={<HeaderPaletteSearch />}
						actions={mailOn ? (
							<Link
								href="/inbox"
								className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
							>
								{t("module.mail")}
							</Link>
						) : undefined}
					/>
					<main className="mx-auto w-full min-w-0 max-w-5xl flex-1 px-4 py-6 max-md:pb-24 sm:px-6">
						{children}
					</main>
				</div>
				<AppToaster />
			</ComposeProvider>
		</MailboxProvider>
	);
}
