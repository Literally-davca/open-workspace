"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useLanguage } from "@/components/language-provider";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useVisibleAppsState } from "./use-visible-apps";

/**
 * Shows an app's screens only while this account can open that app. While the installation's
 * answer is still loading, nothing of the screen is drawn yet, so a disabled module never
 * flashes its UI before the notice replaces it. When the answer cannot be read at all, the
 * screens show as they always did; the app's routes refuse requests on their own.
 */
export function AppPageGate({ app, account, children }: { app: string; account?: string | null; children: ReactNode }) {
	const { apps: visible, failed } = useVisibleAppsState(account);
	if (!visible && !failed) return <div aria-hidden="true" className="h-full min-h-0" />;
	if (!visible || visible.some((entry) => entry.id === app)) return <>{children}</>;
	return <AppUnavailable />;
}

/** The notice shown in place of an app's screen the account cannot open, or that this build does not contain. */
export function AppUnavailable() {
	const { t } = useLanguage();
	const user = useCurrentUser();
	const isAdmin = user?.role === "admin";
	return (
		<div className="flex h-full min-h-[50dvh] flex-col items-center justify-center gap-2 p-8 text-center">
			<h1 className="text-lg font-semibold text-fg">{t("apps.unavailable")}</h1>
			<p className="max-w-md text-sm text-fg-muted">
				{isAdmin ? t("apps.unavailableHint") : t("workspace.moduleDisabled.bodyUser")}
			</p>
			<div className="mt-2 flex items-center gap-3">
				<Link href="/launch" className="text-sm font-medium text-fg underline">{t("workspace.moduleDisabled.backToLauncher")}</Link>
				{isAdmin && (
					<Link href="/plugins" className="text-sm font-medium text-fg underline">{t("workspace.moduleDisabled.adminModules")}</Link>
				)}
			</div>
		</div>
	);
}
