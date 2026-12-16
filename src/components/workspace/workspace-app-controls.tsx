"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useState } from "react";
import { HelpCircle } from "@/components/icons";
import { MailboxProvider } from "@/components/mailbox-provider";
import { SettingsModal } from "@/components/settings/settings-modal";
import { AppsMenu } from "@/components/apps-menu";
import { useLanguage } from "@/components/language-provider";
import { useCurrentUser } from "@/hooks/use-current-user";
import { getAvatarColorStyle } from "@/lib/avatar-colors";

/**
 * The right-hand header controls for modules without a MailboxProvider:
 * settings, the apps menu, and the account avatar. Mirrors the Mail/Drive
 * header (SettingsModal + MailboxSelector) in size and look; the avatar
 * links to settings instead of opening the account menu.
 */
export function WorkspaceAppControls() {
	const { t } = useLanguage();
	const pathname = usePathname() ?? "/launch";
	const user = useCurrentUser();
	const [avatarFailed, setAvatarFailed] = useState(false);
	const initials = (user?.name || user?.email || "U").trim().charAt(0).toUpperCase();
	const showAvatar = !!user?.hasAvatar && !avatarFailed;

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
			<Link
				href={`${pathname}?settings=account`}
				title={user ? `${user.name} (${user.email})` : t("workspace.controls.account")}
				aria-label={t("workspace.controls.accountSettings")}
				className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-strong"
			>
				{showAvatar ? (
					<img
						src="/api/profile/avatar"
						alt=""
						className="h-8 w-8 rounded-full border border-line object-cover"
						onError={() => setAvatarFailed(true)}
					/>
				) : (
					<span
						className="flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold"
						style={getAvatarColorStyle(user?.email || user?.name || "U")}
						aria-hidden="true"
					>
						{initials}
					</span>
				)}
			</Link>
		</div>
	);
}
