"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, Copy, Download, Link2, Monitor, Smartphone } from "@/components/icons";
import { HelpLink } from "@/components/help/help-link";
import { useLanguage } from "@/components/language-provider";
import { useSettingsHeaderClass } from "@/components/settings/settings-heading";
import { authFetch } from "@/lib/auth/client";

const RELEASE_BASE =
	"https://github.com/Literally-davca/open-workspace/releases/download/desktop-stable";
const RELEASE_PAGE =
	"https://github.com/Literally-davca/open-workspace/releases/tag/desktop-stable";

const DOWNLOADS = [
	{ key: "windows", file: "OpenWorkspaceDesktop-Setup-x86_64.exe" },
	{ key: "macos", file: "OpenWorkspaceDesktop-arm64.dmg" },
	{ key: "linux", file: "open-workspace-desktop_amd64.deb" },
] as const;

type PairingState = {
	deepLink: string;
	shortCode: string;
	expiresAt: number;
	serverUrl: string;
};

/**
 * Settings > Desktop app: 1-click quick connect (`openworkspace://connect`),
 * mobile QR/code connect, external mail/DAV client shortcuts, and download links.
 */
export function DesktopAppSettings() {
	const { t, locale } = useLanguage();
	const cs = locale === "cs";
	const headerClass = useSettingsHeaderClass();
	const [serverUrl, setServerUrl] = useState("");
	const [pairing, setPairing] = useState<PairingState | null>(null);
	const [pairingBusy, setPairingBusy] = useState(false);
	const [pairingError, setPairingError] = useState<string | null>(null);
	const [copiedCode, setCopiedCode] = useState(false);

	useEffect(() => {
		setServerUrl(window.location.origin);
	}, []);

	const startQuickConnect = async (target: "desktop" | "mobile") => {
		setPairingBusy(true);
		setPairingError(null);
		try {
			const res = await authFetch("/api/auth/app-pairing", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ target }),
			});
			const data = (await res.json().catch(() => ({}))) as {
				deepLink?: string;
				shortCode?: string;
				expiresAt?: number;
				serverUrl?: string;
				error?: string;
			};
			if (!res.ok || !data.deepLink || !data.shortCode || !data.expiresAt) {
				throw new Error(data.error || (cs ? "Nepodařilo se vygenerovat párovací kód." : "Failed to generate pairing code."));
			}
			setPairing({
				deepLink: data.deepLink,
				shortCode: data.shortCode,
				expiresAt: data.expiresAt,
				serverUrl: data.serverUrl || window.location.origin,
			});
			if (target === "desktop") {
				window.location.href = data.deepLink;
			}
		} catch (err) {
			setPairingError(err instanceof Error ? err.message : "Error");
		} finally {
			setPairingBusy(false);
		}
	};

	const copyCode = async () => {
		if (!pairing) return;
		await navigator.clipboard.writeText(pairing.shortCode).catch(() => undefined);
		setCopiedCode(true);
		setTimeout(() => setCopiedCode(false), 2000);
	};

	return (
		<div className="space-y-6">
			<div>
				<h1 className={headerClass}>{t("settingsPage.desktop.title")}</h1>
				<p className="mt-1 text-sm text-fg-muted">{t("settingsPage.desktop.description")}</p>
			</div>

			{/* Quick Connect Card */}
			<section data-ow-highlight="quick-connect" className="rounded-2xl border border-accent/30 bg-surface p-5 shadow-2xs">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<h2 className="flex items-center gap-2 text-base font-semibold text-fg">
							<Link2 aria-hidden="true" className="h-5 w-5 text-accent" />
							{cs ? "Rychlé připojení aplikace" : "Quick App Connect"}
						</h2>
						<p className="mt-1 text-sm text-fg-muted">
							{cs
								? "Připojte Open Workspace Desktop nebo mobilní zařízení jedním kliknutím bez ručního opisování adresy serveru a přihlašování."
								: "Connect Open Workspace Desktop or a mobile device in one click without manually typing the server URL."}
						</p>
					</div>
				</div>

				<div className="mt-4 flex flex-wrap gap-2">
					<button
						type="button"
						disabled={pairingBusy}
						onClick={() => void startQuickConnect("desktop")}
						className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
					>
						<Monitor className="h-4 w-4" />
						{pairingBusy
							? cs
								? "Připravuji připojení…"
								: "Preparing…"
							: cs
								? "Připojit desktopovou aplikaci"
								: "Connect Desktop App"}
					</button>
					<button
						type="button"
						disabled={pairingBusy}
						onClick={() => void startQuickConnect("mobile")}
						className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-subtle px-4 py-2 text-sm font-medium text-fg hover:bg-surface-muted disabled:opacity-50"
					>
						<Smartphone className="h-4 w-4" />
						{cs ? "Vygenerovat párovací kód pro mobil" : "Generate mobile pairing code"}
					</button>
					<Link
						href="?settings=app-passwords&highlight=dav-sync"
						className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-surface-muted"
					>
						{cs ? "Apple Mail / Thunderbird / DAV" : "Apple Mail / Thunderbird / DAV"}
					</Link>
				</div>

				{pairingError && (
					<p role="alert" className="mt-3 text-xs text-red-600">{pairingError}</p>
				)}

				{pairing && (
					<div className="mt-4 space-y-2 rounded-xl border border-line bg-surface-subtle p-4">
						<p className="text-xs font-medium text-fg">
							{cs
								? "Párovací kód platí 5 minut a lze ho použít jednou. Pokud se aplikace neotevřela automaticky, zadejte tento kód:"
								: "Pairing code is valid for 5 minutes (single-use). If the app didn't open automatically, enter this code:"}
						</p>
						<div className="flex flex-wrap items-center gap-2">
							<code className="rounded-lg border border-line bg-surface px-3 py-1.5 font-mono text-base font-bold tracking-widest text-fg">
								{pairing.shortCode}
							</code>
							<button
								type="button"
								onClick={() => void copyCode()}
								className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-muted"
							>
								{copiedCode ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
								{copiedCode ? (cs ? "Zkopírováno" : "Copied") : cs ? "Kopírovat kód" : "Copy code"}
							</button>
							<a
								href={pairing.deepLink}
								className="inline-flex items-center gap-1 rounded-lg bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/20"
							>
								{cs ? "Znovu otevřít aplikaci" : "Open app again"}
							</a>
						</div>
						<p className="text-[11px] text-fg-muted">
						{cs ? "Adresa serveru:" : "Server address:"}{" "}
						<code className="font-mono font-medium text-fg">{pairing.serverUrl}</code>
					</p>
					<p className="text-[11px] text-fg-muted">
							{cs
								? "Připojená zařízení můžete kdykoli odpojit v Nastavení → Zařízení."
								: "You can revoke connected devices anytime in Settings → Devices."}
						</p>
					</div>
				)}
			</section>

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
				<p className="mt-3 text-xs text-fg-muted">
					{t("settingsPage.desktop.unsignedHint")}{" "}
					<HelpLink slug="desktop-install-and-update" className="text-xs" />
				</p>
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
				</ol>
				<p className="mt-3 text-xs text-fg-muted">
					<HelpLink slug="network-drive-webclient-errors" className="text-xs" />
				</p>
			</section>
		</div>
	);
}
