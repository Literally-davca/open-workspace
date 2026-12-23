"use client";

/*
 * OpenMarket: catalog, detail, installed add-ons, private manifests and
 * tokens. Admins manage installs/tokens; everyone signed in can open an
 * enabled add-on. External add-on UI is only ever a plain link or an
 * iframe with a sandbox that excludes allow-same-origin, so it gets no
 * access to the workspace session, cookies or DOM.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { AppHeader, HeaderPaletteSearch } from "@/components/app-header";
import { WORKSPACE_APP_ICONS } from "@/lib/apps/workspace-icons";
import { useLanguage } from "@/components/language-provider";
import { StepUpDialog } from "@/components/settings/step-up-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/design-system";
import { useSecurityStatus } from "@/components/settings/security-status-store";
import { authFetch } from "@/lib/auth/client";
import {
	defaultGrantedScopes,
	grantedNeedsMailboxes,
	isWriteScope,
	marketGrantBlockers,
	mergeStableOrder,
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
	const [manifestError, setManifestError] = useState<string | null>(null);
	const tokenRef = useRef<HTMLElement>(null);
	const manifestErrorRef = useRef<HTMLParagraphElement>(null);
	const iframeRef = useRef<HTMLElement>(null);

	const load = useCallback(async () => {
		const response = await authFetch("/api/market", { cache: "no-store" });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const fresh = (await response.json()) as MarketData;
		// Keep on-screen order across reloads so the catalog/installs do not
		// reshuffle (and flicker) after every action.
		setData((previous) =>
			previous
				? {
						...fresh,
						addons: mergeStableOrder(previous.addons, fresh.addons),
						installs: mergeStableOrder(previous.installs, fresh.installs),
					}
				: fresh,
		);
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

	// The detail is a modal dialog over the catalog. The one-time token
	// banner renders at the top of the page, so issuing a token closes
	// the dialog (see doInstall/doIssueToken) and scrolls the banner in.
	useEffect(() => {
		if (!tokenOnce) return;
		tokenRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
	}, [tokenOnce]);

	useEffect(() => {
		if (!openId) return;
		iframeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
	}, [openId]);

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

	async function run(
		action: () => Promise<void>,
		options?: { success?: string; inlineError?: (message: string) => void },
	) {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			await action();
			await load();
			if (options?.success) toast.success(options.success);
		} catch (cause) {
			const message = cause instanceof Error && cause.message ? cause.message : t("market.actionFailed");
			// The error banner is at the top of a long page; actions at the
			// bottom (manifest form, detail) looked like dead buttons.
			if (options?.inlineError) options.inlineError(message);
			else setError(message);
			toast.error(message);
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
		if (typeof body.token === "string") {
			setSelectedId(null);
			setTokenOnce(body.token);
			toast.success(t("market.tokenIssued"));
		}
		setCopied(false);
	}

	async function doIssueToken(install: MarketInstallView, stepUpToken?: string) {
		const body = await call("/api/market/installs/token", {
			method: "POST",
			body: JSON.stringify({ installId: install.id, ...grantPayload(), stepUpToken }),
		});
		if (typeof body.token === "string") {
			setSelectedId(null);
			setTokenOnce(body.token);
			toast.success(t("market.tokenIssued"));
		}
		setCopied(false);
	}

	function startInstall(addon: MarketAddonView) {
		if (issueToken && granted.length > 0 && tokenNeedsStepUp(granted)) {
			setPending({ kind: "install", addon });
			return;
		}
		void run(() => doInstall(addon), { success: t("market.installedOk") });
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
	const installBlockers = marketGrantBlockers({
		granted,
		approveWrite,
		mailboxCount: mailboxIds.length,
		tokenWillBeIssued: issueToken && granted.length > 0,
		requireScopes: false,
	});
	const tokenBlockers = marketGrantBlockers({
		granted,
		approveWrite,
		mailboxCount: mailboxIds.length,
		tokenWillBeIssued: true,
		requireScopes: true,
	});
	const installBlocked = busy || installBlockers.length > 0;
	const tokenBlocked = busy || tokenBlockers.length > 0;
	const blockerText = (blockers: typeof installBlockers) =>
		blockers.map((blocker) => t(`market.blocker.${blocker}` as MarketStringKey));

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
		<div className="min-h-dvh bg-canvas text-fg lg:pr-(--ep-right-rail-width) transition-[padding-right] duration-200 motion-reduce:transition-none">
			<AppHeader sticky icon={WORKSPACE_APP_ICONS.market} title={t("market.title")} href="/market" search={<HeaderPaletteSearch />} />
			<main className="mx-auto w-full max-w-5xl px-4 py-8 max-md:pb-24 sm:px-6">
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
					<section ref={tokenRef} className="mt-6 scroll-mt-24 rounded-2xl border border-blue-300 bg-blue-50 p-5 dark:border-blue-800 dark:bg-blue-950">
						<p className="text-sm font-medium">{t("market.tokenOnce")}</p>
						<code className="mt-3 block break-all rounded-lg bg-surface px-3 py-2 text-xs">{tokenOnce}</code>
						<div className="mt-3 flex gap-2">
							<button
								type="button"
								className={primaryButton}
								onClick={() => {
									navigator.clipboard
										.writeText(tokenOnce)
										.then(() => setCopied(true))
										.catch(() => toast.error(t("market.copyFailed")));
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
					<section ref={iframeRef} className="mt-6 scroll-mt-24 rounded-2xl border border-line bg-surface p-5 shadow-sm">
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

				{!data && !error && (
					<div className="mt-8 space-y-3" aria-busy="true" aria-live="polite">
						<p className="text-sm text-fg-muted">{t("market.loading")}</p>
						<div className="grid gap-3 sm:grid-cols-2">
							{[0, 1, 2, 3].map((index) => (
								<div key={index} className="h-36 animate-pulse rounded-2xl border border-line bg-surface-muted" />
							))}
						</div>
					</div>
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
										{data?.isAdmin && install.enabled && addon.scopes.length > 0 && (
											<button
												type="button"
												className={ghostButton}
												title={t("market.tokenHint")}
												onClick={() => select(addon)}
											>
												{install.tokenStatus === "active" ? t("market.rotateToken") : t("market.issueToken")}
											</button>
										)}
										{data?.isAdmin && (
											<>
												<button
													type="button"
													className={ghostButton}
													disabled={busy}
													onClick={() =>
														void run(
															async () => {
																await call("/api/market/installs", {
																	method: "PATCH",
																	body: JSON.stringify({ installId: install.id, enabled: !install.enabled }),
																});
															},
															{ success: install.enabled ? t("market.disabledOk") : t("market.enabledOk") },
														)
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
														void run(
															async () => {
																await call(`/api/market/installs?id=${encodeURIComponent(install.id)}`, {
																	method: "DELETE",
																});
															},
															{ success: t("market.uninstalledOk") },
														);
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
				{([
					{ kind: "built-in", title: t("market.sectionBuiltIn"), hint: t("market.sectionBuiltInHint") },
					{ kind: "external", title: t("market.sectionExternal"), hint: t("market.sectionExternalHint") },
				] as const).map((group) => {
					const addons = (data?.addons ?? []).filter((addon) => addon.kind === group.kind);
					if (addons.length === 0) return null;
					return (
						<section key={group.kind} className="mt-10">
							<h2 className="text-base font-semibold">{group.title}</h2>
							<p className="mt-1 max-w-3xl text-sm text-fg-muted">{group.hint}</p>
							<div className="mt-3 grid gap-3 sm:grid-cols-2">
								{addons.map((addon) => {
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
														void run(
															async () => {
																await call(`/api/market/addons?id=${encodeURIComponent(addon.id)}`, {
																	method: "DELETE",
																});
															},
															{ success: t("market.removedOk") },
														);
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
					);
				})}

				{/* --------------------------------------------------------- detail */}
				{/* A modal dialog, not a section under the catalog: the detail used
				    to render below the whole page, off-screen from the click. */}
				<Dialog open={selected !== null} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
					{selected && (
						<DialogContent
							className="flex max-h-[calc(100dvh-2rem)] w-[min(640px,calc(100vw-2rem))] flex-col overflow-hidden bg-surface p-0 text-fg"
							closeLabel={t("market.close")}
						>
							<div className="border-b border-line px-6 pb-4 pt-6">
								<div className="flex flex-wrap items-center gap-2 pr-8">
									<DialogTitle className="text-lg font-semibold text-fg">{selected.name[lang]}</DialogTitle>
									<span className={`rounded-full px-2 py-0.5 text-xs ${selected.status === "available" ? "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200" : "bg-surface-muted text-fg-muted"}`}>
										{selected.status === "available" ? t("market.available") : t("market.comingSoon")}
									</span>
									<span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs">
										{selected.source === "private" ? t("market.privateBadge") : t("market.officialBadge")}
									</span>
									{installsByAddon.has(selected.id) && (
										<span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-900 dark:bg-blue-950 dark:text-blue-200">
											{t("market.installedBadge")}
										</span>
									)}
								</div>
								<DialogDescription className="mt-2 text-sm text-fg-muted">
									{selected.description[lang]}
								</DialogDescription>
							</div>

							<div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
								{error && (
									<p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
										{error}
									</p>
								)}

								<section>
									<h3 className="text-sm font-semibold">{t("market.about")}</h3>
									{selected.note && <p className="mt-2 text-sm">{selected.note[lang]}</p>}
									<dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
										<dt className="text-fg-muted">{t("market.versionLabel")}</dt>
										<dd>{selected.version}</dd>
										{selected.vendor && (
											<>
												<dt className="text-fg-muted">{t("market.vendor")}</dt>
												<dd>{selected.vendor}</dd>
											</>
										)}
										<dt className="text-fg-muted">{t("market.source")}</dt>
										<dd>{selected.source === "private" ? t("market.privateBadge") : t("market.officialBadge")}</dd>
										{selected.homepage && (
											<>
												<dt className="text-fg-muted">{t("market.homepage")}</dt>
												<dd className="min-w-0">
													<a href={selected.homepage} target="_blank" rel="noopener noreferrer" className="break-all text-blue-600 underline dark:text-blue-400">
														{selected.homepage}
													</a>
												</dd>
											</>
										)}
									</dl>
								</section>

								<section>
									<h3 className="text-sm font-semibold">{t("market.declaredScopes")}</h3>
									{selected.scopes.length === 0 ? (
										<p className="mt-1 text-sm text-fg-muted">{t("market.noScopes")}</p>
									) : (
										<ul className="mt-2 space-y-1.5 text-sm text-fg-muted">
											{selected.scopes.map((scope) => (
												<li key={scope} className="flex flex-wrap items-center gap-2">
													<span className="text-fg-body">{scopeLabel(scope)}</span>
													<code className="rounded bg-surface-muted px-1.5 py-0.5 text-xs">{scope}</code>
													<span className={`rounded-full px-2 py-0.5 text-xs ${isWriteScope(scope) ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" : "bg-surface-muted"}`}>
														{isWriteScope(scope) ? t("market.write") : t("market.readOnly")}
													</span>
												</li>
											))}
										</ul>
									)}
								</section>

								{data?.isAdmin && selected.status === "available" && !installsByAddon.has(selected.id) && (
									<section className="space-y-4 rounded-2xl border border-line bg-canvas p-4">
										<h3 className="text-sm font-semibold">{t("market.install")}</h3>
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
										{blockerText(installBlockers).map((text) => (
											<p key={text} className="text-sm text-amber-700 dark:text-amber-300">{text}</p>
										))}
									</section>
								)}

								{data?.isAdmin &&
									(() => {
										const install = installsByAddon.get(selected.id);
										if (!install) return null;
										if (!install.enabled) {
											return (
												<section className="rounded-2xl border border-line bg-canvas p-4">
													<h3 className="text-sm font-semibold">{t("market.token")}</h3>
													<p className="mt-2 text-sm text-fg-muted">{t("market.tokenDisabledHint")}</p>
												</section>
											);
										}
										return (
											<section className="space-y-4 rounded-2xl border border-line bg-canvas p-4">
												<h3 className="text-sm font-semibold">{t("market.token")}</h3>
												<p className="text-sm">{tokenStatusText(install)}</p>
												{scopeCheckboxes(selected)}
												{blockerText(tokenBlockers).map((text) => (
													<p key={text} className="text-sm text-amber-700 dark:text-amber-300">{text}</p>
												))}
											</section>
										);
									})()}
							</div>

							{/* Actions stay visible however long the sections get. */}
							<div className="flex flex-wrap items-center gap-2 border-t border-line px-6 py-4">
								{data?.isAdmin && selected.status === "available" && !installsByAddon.has(selected.id) && (
									<button
										type="button"
										className={primaryButton}
										disabled={installBlocked}
										onClick={() => startInstall(selected)}
									>
										{issueToken && granted.length > 0 ? t("market.confirmInstall") : t("market.installNoToken")}
									</button>
								)}
								{data?.isAdmin &&
									(() => {
										const install = installsByAddon.get(selected.id);
										if (!install?.enabled) return null;
										return (
											<>
												<button
													type="button"
													className={primaryButton}
													disabled={tokenBlocked}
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
															void run(
																async () => {
																	await call(
																		`/api/market/installs/token?id=${encodeURIComponent(install.id)}`,
																		{ method: "DELETE" },
																	);
																},
																{ success: t("market.revokedOk") },
															);
														}}
													>
														{t("market.revokeToken")}
													</button>
												)}
											</>
										);
									})()}
								<button type="button" className={`${ghostButton} ml-auto`} onClick={() => setSelectedId(null)}>
									{t("market.close")}
								</button>
							</div>
						</DialogContent>
					)}
				</Dialog>

				{/* -------------------------------------------------- private add-ons */}
				{data?.isAdmin && (
					<section className="mt-10 rounded-2xl border border-line bg-surface p-5 shadow-sm">
						<h2 className="text-base font-semibold">{t("market.addPrivate")}</h2>
						<p className="mt-2 text-sm text-fg-muted">{t("market.manifestHint")}</p>
						<textarea
							value={manifestText}
							onChange={(event) => { setManifestText(event.target.value); setManifestError(null); }}
							placeholder={t("market.manifestPlaceholder")}
							rows={12}
							spellCheck={false}
							className="mt-3 w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-xs outline-none focus:border-blue-400"
						/>
						{manifestError && (
							<p
								ref={manifestErrorRef}
								role="alert"
								className="mt-3 scroll-mt-24 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
							>
								{manifestError}
							</p>
						)}
						<button
							type="button"
							className={`${primaryButton} mt-3`}
							disabled={busy || !manifestText.trim()}
							onClick={() => {
								setManifestError(null);
								void run(
									async () => {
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
									},
									{
										success: t("market.registeredOk"),
										inlineError: (message) => {
											setManifestError(message);
											requestAnimationFrame(() =>
												manifestErrorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
											);
										},
									},
								);
							}}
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
