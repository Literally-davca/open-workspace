"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ComposeProvider } from "@/components/compose/compose-context";
import { MailboxProvider } from "@/components/mailbox-provider";
import { WorkspaceAppControls } from "@/components/workspace/workspace-app-controls";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";

export default function ContactsLayout({ children }: { children: ReactNode }) {
	return (
		<MailboxProvider>
			<ComposeProvider>
				<div className="flex min-h-dvh flex-col bg-canvas text-fg lg:pr-12">
					<header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-4 sm:px-6">
						<Link href="/contacts" className="flex items-center gap-2.5">
							<img src={WORKSPACE_APP_ICONS.contacts} alt="" className="h-8 w-8" />
							<span className="text-lg font-medium tracking-tight text-fg">OpenContacts</span>
						</Link>
						<div className="flex items-center gap-2">
							<Link
								href="/inbox"
								className="hidden rounded-full border border-line px-3 py-1.5 text-xs font-medium text-fg-body hover:bg-surface-muted sm:inline-flex"
							>
								Mail
							</Link>
							<WorkspaceAppControls />
						</div>
					</header>
					<main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
						{children}
					</main>
				</div>
			</ComposeProvider>
		</MailboxProvider>
	);
}
