"use client";

/*
 * OpenMarket: catalog, detail, installed add-ons, private manifests and
 * tokens. Admins manage installs/tokens; everyone signed in can open an
 * enabled add-on. External add-on UI is only ever a plain link or an
 * iframe with a sandbox that excludes allow-same-origin, so it gets no
 * access to the workspace session, cookies or DOM.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppHeader } from "@/components/app-header";
import { useLanguage } from "@/components/language-provider";
import { StepUpDialog } from "@/components/settings/step-up-dialog";
import { useSecurityStatus } from "@/components/settings/security-status-store";
import { authFetch } from "@/lib/auth/client";
import {
	defaultGrantedScopes,
	grantedNeedsMailboxes,
	isWriteScope,
	tokenNeedsStepUp,
	type MarketScope,
} from "@/lib/market/core";
import { marketText, type MarketStringKey } from "@/lib/market/i18n";
import type { MarketAddonView, MarketInstallView } from "@/lib/market/service";

type MarketData = {
	addons: MarketAddonView[];
	installs: MarketInstallView[];
	isAdmin: boolean;
	mailboxes: { id: string; address: string }[];
};

type PendingAction =
	| { kind: "install"; addon: MarketAddonView }
	| { kind: "token"; install: MarketInstallView; addon: MarketAddonView };

const primaryButton =
	"rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60";
const ghostButton =
	"rounded-full border border-line px-4 py-2 text-sm font-medium text-fg hover:bg-surface-muted disabled:opacity-60";
const dangerButton =
	"rounded-full border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950";

export default function MarketPage() {
	const { locale } = useLanguage();
	const t = useCallback(
		(key: MarketStringKey, vars?: Record<string, string | number>) => marketText(locale, key, vars),
		[locale],
	);
	const lang = locale.toLowerCase().startsWith("cs") ? "cs" : "en";
	const { status } = useSecurityStatus();

	const [data, setData] = useState<MarketData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [openId, setOpenId] = useState<string | null>(null);
	const [granted, setGranted] = useState<MarketScope[]>([]);
	const [approveWrite, setApproveWrite] = useState(false);
	const [mailboxIds, setMailboxIds] = useState<string[]>([]);
	const [issueToken, setIssueToken] = useState(true);
	const [manifestText, setManifestText] = useState("");
	const [tokenOnce, setTokenOnce] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const [pending, setPending] = useState<PendingAction | null>(null);

	const load = useCallback(async () => {
		const response = await authFetch("/api/market", { cache: "no-store" });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		setData((await response.json()) as MarketData);
	}, []);

	useEffect(() => {
		load().catch(() => setError(t("market.loadFailed")));
	}, [load, t]);

	const addonsById = useMemo(
		() => new Map((data?.addons ?? []).map((addon) => [addon.id, addon])),
		[data],
	);
	const installsByAddon = useMemo(
		() => new Map((data?.installs ?? []).map((install) => [install.addonId, install])),
		[data],
	);
	const selected = selectedId ? (addonsById.get(selectedId) ?? null) : null;
	const openAddon = openId ? (addonsById.get(openId) ?? null) : null;

	function select(addon: MarketAddonView) {
		setSelectedId(addon.id);
		// For an installed add-on the form starts from the recorded grant, so
		// rotating a token does not silently drop write scopes (re-approving
		// write access is still required).
		const install = installsByAddon.get(addon.id);
		setGranted(install ? install.grantedScopes : defaultGrantedScopes(addon.scopes));
		setApproveWrite(false);
		setMailboxIds(install ? install.mailboxIds : []);
		setIssueToken(addon.scopes.length > 0);
		setError(null);
	}

	async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
		const response = await authFetch(path, {
			...init,
			headers: { "Content-Type": "application/json" },
		});
		const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
		if (!response.ok) {
			throw new Error(typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
		}
		return body;
	}

	async function run(action: () => Promise<void>) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await action();
			await load();
		} catch (cause) {
			setError(cause instanceof Error && cause.message ? cause.message : t("market.actionFailed"));
		} finally {
			setBusy(false);
		}
	}

	function grantPayload() {
		return {
			grantedScopes: granted,
			approveWrite,
			mailboxIds,
		};
	}

	async function doInstall(addon: MarketAddonView, stepUpToken?: string) {
		const body = await call("/api/market/installs", {
			method: "POST",
			body: JSON.stringify({
				addonId: addon.id,
				...grantPayload(),
				issueToken: issueToken && granted.length > 0,
				stepUpToken,
			}),
		});
		if (typeof body.token === "string") setTokenOnce(body.token);
		setCopied(false);
	}

	async function doIssueToken(install: MarketInstallView, stepUpToken?: string) {
		const body = await call("/api/market/installs/token", {
			method: "POST",
			body: JSON.stringify({ installId: install.id, ...grantPayload(), stepUpToken }),
		});
		if (typeof body.token === "string") setTokenOnce(body.token);
		setCopied(false);
	}

	function startInstall(addon: MarketAddonView) {
		if (issueToken && granted.length > 0 && tokenNeedsStepUp(granted)) {
			setPending({ kind: "install", addon });
			return;
		}
		void run(() => doInstall(addon));
	}

	function startIssueToken(install: MarketInstallView, addon: MarketAddonView) {
		// Reuse the grant form state of the detail panel for this add-on.
		if (tokenNeedsStepUp(granted)) {
			setPending({ kind: "token", install, addon });
			return;
		}
		void run(() => doIssueToken(install));
	}

	const scopeLabel = (scope: MarketScope) => t(`market.scope.${scope}` as MarketStringKey);
	const hasWriteGranted = granted.some((scope) => isWriteScope(scope));
	const needsMailboxes = grantedNeedsMailboxes(granted);
	const installBlocked =
		busy ||
		(hasWriteGranted && !approveWrite) ||
		(issueToken && needsMailboxes && mailboxIds.length === 0);

	function scopeCheckboxes(addon: MarketAddonView) {
		if (addon.scopes.length === 0) return <p className="text-sm text-fg-muted">{t("market.noScopes")}</p>;
		return (
			<fieldset className="space-y-2">
				<legend className="text-sm font-medium">{t("market.grantScopes")}</legend>
				{addon.scopes.map((scope) => (
					<label key={scope} className="flex items-start gap-3 text-sm">
						<input
							type="checkbox"
							className="mt-1"
							checked={granted.includes(scope)}
							onChange={(event) =>
								setGranted((current) =>
									event.target.checked
										? [...current, scope]
										: current.filter((item) => item !== scope),
								)
							}
						/>
						<span>
							{scopeLabel(scope)}{" "}
							<span className="text-xs text-fg-muted">
								({scope} · {isWriteScope(scope) ? t("market.write") : t("market.readOnly")})
							</span>
						</span>
					</label>
				))}
				{hasWriteGranted && (
					<label className="flex items-start gap-3 text-sm font-medium">
						<input
							type="checkbox"
							className="mt-1"
							checked={approveWrite}
							onChange={(event) => setApproveWrite(event.target.checked)}
						/>
						<span>{t("market.approveWrite")}</span>
					</label>
				)}
				{needsMailboxes && data && (
					<fieldset className="space-y-2 pt-2">
						<legend className="text-sm font-medium">{t("market.mailboxes")}</legend>
						{data.mailboxes.map((mailbox) => (
							<label key={mailbox.id} className="flex items-center gap-3 text-sm">
								<input
									type="checkbox"
									checked={mailboxIds.includes(mailbox.id)}
									onChange={(event) =>
										setMailboxIds((current) =>
											event.target.checked
												? [...current, mailbox.id]
												: current.filter((id) => id !== mailbox.id),
										)
									}
								/>
								{mailbox.address}
							</label>
						))}
						<p className="text-xs text-fg-muted">{t("market.mailboxesHint")}</p>
					</fieldset>
				)}
			</fieldset>
		);
	}

	function tokenStatusText(install: MarketInstallView): string {
		switch (install.tokenStatus) {
			case "active":
				return t("market.tokenActive", { prefix: install.tokenPrefix ?? "" });
			case "revoked":
				return t("market.tokenRevoked");
			case "missing":
				return t("market.tokenMissing");
			default:
				return t("market.tokenNone");
		}
	}

	return (
		<div className="min-h-dvh bg-canvas text-fg">
			<AppHeader sticky title={t("market.title")} href="/market" />
			<main className="mx-auto w-full max-w-5xl px-4 py-8">
				<p className="max-w-3xl text-sm text-fg-muted">{t("market.subtitle")}</p>
				{data && !data.isAdmin && (
					<p className="mt-3 max-w-3xl text-sm text-fg-muted">{t("market.adminOnly")}</p>
				)}
				{error && (
					<p role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
						{error}
					</p>
				)}

				{tokenOnce && (
					<section className="mt-6 rounded-2xl border border-blue-300 bg-blue-50 p-5 dark:border-blue-800 dark:bg-blue-950">
						<p className="text-sm font-medium">{t("market.tokenOnce")}</p>
						<code className="mt-3 block break-all rounded-lg bg-surface px-3 py-2 text-xs">{tokenOnce}</code>
						<div className="mt-3 flex gap-2">
							<button
								type="button"
								className={primaryButton}
								onClick={() => {
									void navigator.clipboard.writeText(tokenOnce).then(() => setCopied(true));
								}}
							>
								{copied ? t("market.copied") : t("market.copyToken")}
							</button>
							<button type="button" className={ghostButton} onClick={() => setTokenOnce(null)}>
								{t("market.done")}
							</button>
						</div>
					</section>
				)}

				{openAddon?.ui?.mode === "iframe" && (
					<section className="mt-6 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<div className="flex items-center justify-between gap-3">
							<h2 className="text-sm font-semibold">{openAddon.name[lang]}</h2>
							<button type="button" className={ghostButton} onClick={() => setOpenId(null)}>
								{t("market.close")}
							</button>
						</div>
						<p className="mt-2 text-xs text-fg-muted">{t("market.iframeNote")}</p>
						<iframe
							title={openAddon.name[lang]}
							src={openAddon.ui.url}
							sandbox="allow-scripts allow-forms allow-popups"
							referrerPolicy="no-referrer"
							loading="lazy"
							className="mt-3 h-[70dvh] w-full rounded-xl border border-line bg-white"
						/>
					</section>
				)}

				{/* ------------------------------------------------------ installed */}
				<section className="mt-8">
					<h2 className="text-base font-semibold">{t("market.installed")}</h2>
					{data && data.installs.length === 0 && (
						<p className="mt-2 text-sm text-fg-muted">{t("market.noneInstalled")}</p>
					)}
					<div className="mt-3 space-y-3">
						{(data?.installs ?? []).map((install) => {
							const addon = addonsById.get(install.addonId);
							if (!addon) return null;
							return (
								<article key={install.id} className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
									<div className="flex flex-wrap items-center gap-2">
										<h3 className="font-semibold">{addon.name[lang]}</h3>
										{!install.enabled && (
											<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">{t("market.disabledBadge")}</span>
										)}
										<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">
											{addon.source === "private" ? t("market.privateBadge") : t("market.officialBadge")}
										</span>
									</div>
									<p className="mt-1 text-sm text-fg-muted">{addon.description[lang]}</p>
									{data?.isAdmin && (
										<p className="mt-2 text-xs text-fg-muted">
											{t("market.token")}: {tokenStatusText(install)}
											{install.grantedScopes.length > 0 &&
												` · ${t("market.grantedScopes")}: ${install.grantedScopes.join(", ")}`}
										</p>
									)}
									<div className="mt-3 flex flex-wrap gap-2">
										{install.enabled && addon.launchPath && (
											<Link href={addon.launchPath} className={primaryButton}>
												{t("market.open")}
											</Link>
										)}
										{install.enabled && addon.ui?.mode === "link" && (
											<a href={addon.ui.url} target="_blank" rel="noopener noreferrer" className={primaryButton}>
												{t("market.openExternal")}
											</a>
										)}
										{install.enabled && addon.ui?.mode === "iframe" && (
											<button type="button" className={primaryButton} onClick={() => setOpenId(addon.id)}>
												{t("market.openExternal")}
											</button>
										)}
										<button type="button" className={ghostButton} onClick={() => select(addon)}>
											{t("market.detail")}
										</button>
										{data?.isAdmin && (
											<>
												<button
													type="button"
													className={ghostButton}
													disabled={busy}
													onClick={() =>
														void run(async () => {
															await call("/api/market/installs", {
																method: "PATCH",
																body: JSON.stringify({ installId: install.id, enabled: !install.enabled }),
															});
														})
													}
												>
													{install.enabled ? t("market.disable") : t("market.enable")}
												</button>
												<button
													type="button"
													className={dangerButton}
													disabled={busy}
													onClick={() => {
														if (!window.confirm(t("market.uninstallConfirm"))) return;
														void run(async () => {
															await call(`/api/market/installs?id=${encodeURIComponent(install.id)}`, {
																method: "DELETE",
															});
														});
													}}
												>
													{t("market.uninstall")}
												</button>
											</>
										)}
									</div>
									{data?.isAdmin && install.enabled && <p className="mt-2 text-xs text-fg-muted">{t("market.disableHint")}</p>}
								</article>
							);
						})}
					</div>
				</section>

				{/* -------------------------------------------------------- catalog */}
				<section className="mt-10">
					<h2 className="text-base font-semibold">{t("market.catalog")}</h2>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						{(data?.addons ?? []).map((addon) => {
							const install = installsByAddon.get(addon.id);
							return (
								<article key={addon.id} className="rounded-2xl border border-line bg-surface p-5 shadow-sm">
									<div className="flex flex-wrap items-center gap-2">
										<h3 className="font-semibold">{addon.name[lang]}</h3>
										<span
											className={`rounded-full px-2 py-0.5 text-xs ${
												addon.status === "available"
													? "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200"
													: "bg-surface-muted text-fg-muted"
											}`}
										>
											{addon.status === "available" ? t("market.available") : t("market.comingSoon")}
										</span>
										{addon.source === "official" && addon.status === "available" && (
											<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">{t("market.builtIn")}</span>
										)}
										{addon.source === "private" && (
											<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">{t("market.privateBadge")}</span>
										)}
										{install && (
											<span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-900 dark:bg-blue-950 dark:text-blue-200">
												{t("market.installedBadge")}
											</span>
										)}
									</div>
									<p className="mt-2 text-sm text-fg-muted">{addon.description[lang]}</p>
									<p className="mt-2 text-xs text-fg-muted">
										{t("market.version", { version: addon.version })}
										{addon.vendor ? ` · ${addon.vendor}` : ""}
									</p>
									<div className="mt-3 flex flex-wrap gap-2">
										<button type="button" className={ghostButton} onClick={() => select(addon)}>
											{t("market.detail")}
										</button>
										{data?.isAdmin && addon.source === "private" && !install && (
											<button
												type="button"
												className={dangerButton}
												disabled={busy}
												onClick={() => {
													if (!window.confirm(t("market.removePrivateConfirm"))) return;
													void run(async () => {
														await call(`/api/market/addons?id=${encodeURIComponent(addon.id)}`, {
															method: "DELETE",
														});
													});
												}}
											>
												{t("market.removePrivate")}
											</button>
										)}
									</div>
								</article>
							);
						})}
					</div>
				</section>

				{/* --------------------------------------------------------- detail */}
				{selected && (
					<section className="mt-8 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<div className="flex items-start justify-between gap-3">
							<h2 className="text-base font-semibold">{selected.name[lang]}</h2>
							<button type="button" className={ghostButton} onClick={() => setSelectedId(null)}>
								{t("market.close")}
							</button>
						</div>
						<p className="mt-2 text-sm text-fg-muted">{selected.description[lang]}</p>
						{selected.note && <p className="mt-2 text-sm">{selected.note[lang]}</p>}
						{selected.homepage && (
							<p className="mt-2 text-sm">
								<a href={selected.homepage} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline dark:text-blue-400">
									{selected.homepage}
								</a>
							</p>
						)}
						<h3 className="mt-4 text-sm font-medium">{t("market.declaredScopes")}</h3>
						{selected.scopes.length === 0 ? (
							<p className="mt-1 text-sm text-fg-muted">{t("market.noScopes")}</p>
						) : (
							<ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-fg-muted">
								{selected.scopes.map((scope) => (
									<li key={scope}>
										{scopeLabel(scope)} ({scope} · {isWriteScope(scope) ? t("market.write") : t("market.readOnly")})
									</li>
								))}
							</ul>
						)}

						{data?.isAdmin && selected.status === "available" && !installsByAddon.has(selected.id) && (
							<div className="mt-5 space-y-4 border-t border-line pt-4">
								{scopeCheckboxes(selected)}
								{selected.scopes.length > 0 && (
									<label className="flex items-center gap-3 text-sm">
										<input
											type="checkbox"
											checked={issueToken}
											onChange={(event) => setIssueToken(event.target.checked)}
										/>
										{t("market.issueToken")}
									</label>
								)}
								<button
									type="button"
									className={primaryButton}
									disabled={installBlocked}
									onClick={() => startInstall(selected)}
								>
									{issueToken && granted.length > 0 ? t("market.confirmInstall") : t("market.installNoToken")}
								</button>
							</div>
						)}

						{data?.isAdmin &&
							(() => {
								const install = installsByAddon.get(selected.id);
								if (!install || !install.enabled) return null;
								return (
									<div className="mt-5 space-y-4 border-t border-line pt-4">
										<p className="text-sm">
											{t("market.token")}: {tokenStatusText(install)}
										</p>
										{scopeCheckboxes(selected)}
										<div className="flex flex-wrap gap-2">
											<button
												type="button"
												className={primaryButton}
												disabled={installBlocked || granted.length === 0}
												onClick={() => startIssueToken(install, selected)}
											>
												{install.tokenStatus === "active" ? t("market.rotateToken") : t("market.issueToken")}
											</button>
											{install.tokenStatus === "active" && (
												<button
													type="button"
													className={dangerButton}
													disabled={busy}
													onClick={() => {
														if (!window.confirm(t("market.revokeConfirm"))) return;
														void run(async () => {
															await call(
																`/api/market/installs/token?id=${encodeURIComponent(install.id)}`,
																{ method: "DELETE" },
															);
														});
													}}
												>
													{t("market.revokeToken")}
												</button>
											)}
										</div>
									</div>
								);
							})()}
					</section>
				)}

				{/* -------------------------------------------------- private add-ons */}
				{data?.isAdmin && (
					<section className="mt-10 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold">{t("market.addPrivate")}</h2>
						<p className="mt-2 text-sm text-fg-muted">{t("market.manifestHint")}</p>
						<textarea
							value={manifestText}
							onChange={(event) => setManifestText(event.target.value)}
							placeholder={t("market.manifestPlaceholder")}
							rows={12}
							spellCheck={false}
							className="mt-3 w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-xs outline-none focus:border-blue-400"
						/>
						<button
							type="button"
							className={`${primaryButton} mt-3`}
							disabled={busy || !manifestText.trim()}
							onClick={() =>
								void run(async () => {
									let manifest: unknown;
									try {
										manifest = JSON.parse(manifestText) as unknown;
									} catch {
										throw new Error(t("market.invalidJson"));
									}
									await call("/api/market/addons", {
										method: "POST",
										body: JSON.stringify(manifest),
									});
									setManifestText("");
								})
							}
						>
							{t("market.register")}
						</button>
					</section>
				)}
			</main>

			{pending && (
				<StepUpDialog
					open
					hasPassword={status?.passwordSet ?? false}
					hasPasskey={(status?.passkeys.length ?? 0) > 0}
					requireSecondFactor={status?.requireSecondFactor ?? false}
					totpEnabled={status?.totpEnabled ?? false}
					action="api_key.create"
					onOpenChange={(open) => {
						if (!open) setPending(null);
					}}
					onAuthorized={async (stepUpToken) => {
						const action = pending;
						setPending(null);
						await run(async () => {
							if (action.kind === "install") await doInstall(action.addon, stepUpToken);
							else await doIssueToken(action.install, stepUpToken);
						});
					}}
				/>
			)}
		</div>
	);
}
