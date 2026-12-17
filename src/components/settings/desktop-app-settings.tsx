"use client";

import { useEffect, useState } from "react";
import { Download, Monitor } from "@/components/icons";
import { HelpLink } from "@/components/help/help-link";
import { useLanguage } from "@/components/language-provider";
import { useSettingsHeaderClass } from "@/components/settings/settings-heading";

// Downloads come from the stable channel: builds are assigned to it by
// hand (see docs/desktop-release.md), a push to main only updates the
// rolling desktop-latest build and must not reach users from here.
const RELEASE_BASE =
	"https://github.com/Literally-davca/open-workspace/releases/download/desktop-stable";
const RELEASE_PAGE =
	"https://github.com/Literally-davca/open-workspace/releases/tag/desktop-stable";

const DOWNLOADS = [
	{ key: "windows", file: "OpenWorkspaceDesktop-Setup-x86_64.exe" },
	{ key: "macos", file: "OpenWorkspaceDesktop-arm64.dmg" },
	{ key: "linux", file: "open-workspace-desktop_amd64.deb" },
] as const;

/**
 * Settings > Desktop app: download links for the native sync client and
 * the connection steps. The server URL shown is this instance's origin,
 * which is exactly what the desktop app asks for on first launch.
 */
export function DesktopAppSettings() {
	const { t } = useLanguage();
	const headerClass = useSettingsHeaderClass();
	const [serverUrl, setServerUrl] = useState("");

	useEffect(() => {
		setServerUrl(window.location.origin);
	}, []);

	return (
		<div className="space-y-6">
			<div>
				<h1 className={headerClass}>{t("settingsPage.desktop.title")}</h1>
				<p className="mt-1 text-sm text-fg-muted">{t("settingsPage.desktop.description")}</p>
			</div>

			<section className="rounded-2xl border border-line bg-surface p-5">
				<h2 className="flex items-center gap-2 text-base font-semibold text-fg">
					<Monitor aria-hidden="true" className="h-5 w-5" />
					{t("settingsPage.desktop.downloadTitle")}
				</h2>
				<p className="mt-1 text-sm text-fg-muted">{t("settingsPage.desktop.downloadHint")}</p>
				<div className="mt-4 flex flex-wrap gap-2">
					{DOWNLOADS.map((item) => (
						<a
							key={item.key}
							href={`${RELEASE_BASE}/${item.file}`}
							className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
						>
							<Download aria-hidden="true" className="h-4 w-4" />
							{t(`settingsPage.desktop.download.${item.key}`)}
						</a>
					))}
					<a
						href={RELEASE_PAGE}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-surface-muted"
					>
						{t("settingsPage.desktop.releaseNotes")}
					</a>
				</div>
				<p className="mt-3 text-xs text-fg-muted">{t("settingsPage.desktop.unsignedHint")} <HelpLink slug="desktop-install-and-update" className="text-xs" /></p>
			</section>

			<section className="rounded-2xl border border-line bg-surface p-5">
				<h2 className="text-base font-semibold text-fg">{t("settingsPage.desktop.connectTitle")}</h2>
				<ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-fg">
					<li>{t("settingsPage.desktop.stepInstall")}</li>
					<li>
						{t("settingsPage.desktop.stepServer")}{" "}
						<code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-[13px]">
							{serverUrl || "https://…"}
						</code>
					</li>
					<li>{t("settingsPage.desktop.stepSignIn")}</li>
					<li>{t("settingsPage.desktop.stepMode")}</li>
				</ol>
				<p className="mt-3 text-sm text-fg-muted">{t("settingsPage.desktop.updateHint")}</p>
				<p className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
					<HelpLink slug="desktop-install-and-update" />
					<HelpLink slug="network-drive-webclient-errors" />
				</p>
			</section>
		</div>
	);
}
