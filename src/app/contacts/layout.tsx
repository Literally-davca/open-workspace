"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { ComposeProvider } from "@/components/compose/compose-context";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

export default function ContactsLayout({ children }: { children: ReactNode }) {
	const { t } = useLanguage();
	return (
		<MailboxProvider>
			<ComposeProvider>
				<div className="flex min-h-dvh flex-col bg-canvas text-fg lg:pr-12">
					<AppHeader
						sticky
						icon={WORKSPACE_APP_ICONS.contacts}
						title={t("navigation.contacts")}
						href="/contacts"
						search={<HeaderPaletteSearch />}
						actions={(
							<Link
								href="/inbox"
								className="hidden whitespace-nowrap rounded-full border border-line px-3.5 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
							>
								Mail
							</Link>
						)}
					/>
					<main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
						{children}
					</main>
				</div>
			</ComposeProvider>
		</MailboxProvider>
	);
}
