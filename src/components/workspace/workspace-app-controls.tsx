"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { HelpCircle, Sparkles } from "@/components/icons";
import { useAssistantAvailability } from "@/app/(dashboard)/use-assistant-availability";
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
function contextualHelpHref(pathname: string): string {
	const seg = pathname.split("/").filter(Boolean)[0] ?? "";
	const known = new Set(["crm", "warehouse", "dashboards", "tables", "sites", "mind", "automate", "market", "accounting", "drive", "docs", "sheets", "slides", "calendar", "contacts", "chat", "meet", "forms", "keep", "tasks", "guard", "vault"]);
	return known.has(seg) ? `/help?module=${encodeURIComponent(seg)}` : "/help";
}

export function WorkspaceAppControls() {
	const { t } = useLanguage();
	const user = useCurrentUser();
	const pathname = usePathname() ?? "";
	const assistantEnabled = useAssistantAvailability();

	return (
		<div className="flex shrink-0 items-center gap-1" data-ep-header-assistant="1">
			{assistantEnabled ? (
				<button
					type="button"
					onClick={() => window.dispatchEvent(new CustomEvent("ep:assistant-toggle"))}
					title={t("agent.assistant.open")}
					aria-label={t("agent.assistant.open")}
					className="flex h-10 w-10 items-center justify-center rounded-full text-fg-secondary transition-colors hover:bg-surface-strong hover:text-blue-600"
				>
					<Sparkles size={20} />
				</button>
			) : null}
			<Link
				href={contextualHelpHref(pathname)}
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
