"use client";

import Link from "next/link";
import { Suspense } from "react";
import { HelpCircle } from "@/components/icons";
import { MailboxProvider } from "@/components/mailbox-provider";
import { MailboxSelector } from "@/components/mailbox-selector";
import { SettingsModal } from "@/components/settings/settings-modal";
import { AppsMenu } from "@/components/apps-menu";
import { useLanguage } from "@/components/language-provider";
import { useCurrentUser } from "@/hooks/use-current-user";

/**
 * The account avatar plus its menu (profile, inboxes, add account, sign
 * out), exactly as in the Mail/Drive header. The avatar must never link
 * straight into settings: that is the gear button's job, and sending both
 * to the settings modal made the profile look like a second gear.
 * hideApps because the surrounding header renders its own apps menu.
 */
export function WorkspaceAccountMenu() {
	return (
		<MailboxProvider>
			<MailboxSelector hideApps />
		</MailboxProvider>
	);
}

/**
 * The right-hand header controls for modules without a MailboxProvider:
 * help, settings, the apps menu, and the account avatar. Mirrors the
 * Mail/Drive header (SettingsModal + MailboxSelector) in size, look and
 * behaviour, so the gear opens settings and the avatar opens the account
 * menu everywhere, not just in Mail/Drive.
 */
export function WorkspaceAppControls() {
	const { t } = useLanguage();
	const user = useCurrentUser();

	return (
		<div className="flex shrink-0 items-center gap-1">
			<Link
				href="/help"
				title={t("help.title")}
				aria-label={t("help.title")}
				className="flex h-10 w-10 items-center justify-center rounded-full text-fg-secondary transition-colors hover:bg-surface-strong"
			>
				<HelpCircle size={20} />
			</Link>
			{/* General settings open as a modal over this module, not over the inbox. */}
			<MailboxProvider>
				<Suspense fallback={null}>
					<SettingsModal />
				</Suspense>
			</MailboxProvider>
			<AppsMenu user={user ?? null} />
			<WorkspaceAccountMenu />
		</div>
	);
}
