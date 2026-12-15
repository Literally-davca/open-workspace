"use client";

import Link from "next/link";
import { Settings } from "@/components/icons";
import { AppsMenu } from "@/components/apps-menu";
import { useLanguage } from "@/components/language-provider";
import { useCurrentUser } from "@/hooks/use-current-user";

export function WorkspaceAppControls() {
	const { t } = useLanguage();
	const user = useCurrentUser();
	const initials = (user?.name || user?.email || "U").trim().charAt(0).toUpperCase();

	return (
		<div className="flex shrink-0 items-center gap-1.5">
			<Link
				href="/settings"
				title={t("account.settings")}
				aria-label={t("account.settings")}
				className="flex h-9 w-9 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
			>
				<Settings size={18} />
			</Link>
			<AppsMenu user={user ?? null} />
			<Link
				href="/settings"
				title={user ? `${user.name} (${user.email})` : t("workspace.controls.account")}
				aria-label={t("workspace.controls.accountSettings")}
				className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-semibold text-white transition-transform hover:opacity-95 active:scale-[0.96]"
			>
				{initials}
			</Link>
		</div>
	);
}
