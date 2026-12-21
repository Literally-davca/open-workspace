"use client";

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useAssistantAvailability } from "@mailflare/plugin-sdk/host/app/(dashboard)/use-assistant-availability";
import { authFetch } from "@mailflare/plugin-sdk/host/lib/auth/client";
import { useLanguage } from "@mailflare/plugin-sdk/host/components/language-provider";
import { usePageLoading } from "@mailflare/plugin-sdk/host/components/page-loading";
import { AppIcon } from "@mailflare/plugin-sdk/host/design-system";
import { Copy, ExternalLink, Link2, Sparkles, X } from "@mailflare/plugin-sdk/host/components/icons";
import { openContextMenu } from "@mailflare/plugin-sdk/host/components/context-menu";
import { useVisibleApps } from "@mailflare/plugin-sdk/host/plugins/use-visible-apps";

// Only downloaded when the assistant is on for this account.
const AgentPanel = lazy(() => import("@mailflare/plugin-sdk/host/components/agent/agent-panel").then((module) => ({ default: module.AgentPanel })));

const noChanges = () => () => undefined;

const BADGE_MIN_AGE_MS = 30_000;

/** Each app's number, asked for again when the window comes back (at most every 30 seconds). Empty until known, or if it cannot be read. */
function useBadges() {
	const [badges, setBadges] = useState<Record<string, number>>({});
	useEffect(() => {
		let active = true;
		let loadedAt = 0;
		const load = () => {
			if (document.hidden || Date.now() - loadedAt < BADGE_MIN_AGE_MS) return;
			loadedAt = Date.now();
			void authFetch("/api/apps/badges").then(async (response) => {
				if (!response.ok) return;
				const data = await response.json() as { badges: Record<string, number> };
				if (active) setBadges(data.badges);
			}).catch(() => undefined);
		};
		load();
		window.addEventListener("focus", load);
		return () => {
			active = false;
			window.removeEventListener("focus", load);
		};
	}, []);
	return badges;
}

/**
 * The apps in the menu that this account can open, as a grid of icons, with the AI assistant's message box below.
 * Using the box moves the icons up and away and shows the chat in their place.
 */
export default function LauncherPage() {
	const { t } = useLanguage();
	const apps = useVisibleApps();
	const badges = useBadges();
	// The splash, or the bar across the top, stays up until the apps are known.
	usePageLoading(!apps);
	const assistant = useAssistantAvailability() === true;
	const [chatting, setChatting] = useState(false);
	const [assistantHidden, setAssistantHidden] = useState(false);
	const chat = assistant && chatting && !assistantHidden;
	// The top bar belongs to the layout, so the assistant's header is sent there.
	const headerSlot = useSyncExternalStore(noChanges, () => document.getElementById("launcher-header-slot"), () => null);
	return (
		<div className="relative h-full">
			<div className={`overflow-y-auto transition duration-300 motion-reduce:transition-none h-full ${chat ? "pointer-events-none -translate-y-12 opacity-0" : ""}`} inert={chat}>
				<div className="mx-auto max-w-2xl px-4 py-8 [@media(max-height:560px)]:py-3">
					<h1 className="sr-only">{t("launcher.title")}</h1>
					{/* Keyed, so the grid animates in again once the apps replace the placeholders. */}
				<ul key={apps ? "apps" : "loading"} className="launcher-grid grid grid-cols-3 gap-4 sm:grid-cols-3 md:grid-cols-4 [@media(max-height:560px)]:gap-2">
						{apps?.filter((app) => app.menu).map((app) => (
							<li key={app.id} className="min-w-0">
								<Link
									href={app.href}
									onContextMenu={(event) => {
										event.preventDefault();
										event.stopPropagation();
										const label = t(app.labelKey as Parameters<typeof t>[0]);
										const url = new URL(app.href, window.location.origin).href;
										openContextMenu({
											x: event.clientX,
											y: event.clientY,
											label,
											items: [
												{ label: t("contextMenu.open"), icon: <ExternalLink size={15} />, onSelect: () => window.location.assign(app.href) },
												{ label: t("contextMenu.openInNewTab"), icon: <ExternalLink size={15} />, onSelect: () => window.open(url, "_blank", "noopener") },
												{ separator: true },
												{ label: t("contextMenu.copyLink"), icon: <Link2 size={15} />, onSelect: () => void navigator.clipboard?.writeText(url).catch(() => undefined) },
												{ label: t("contextMenu.copyName"), icon: <Copy size={15} />, onSelect: () => void navigator.clipboard?.writeText(label).catch(() => undefined) },
											],
										});
									}}
									title={t(app.labelKey as Parameters<typeof t>[0])}
									className="group flex h-full min-w-0 flex-col items-center gap-1 rounded-2xl p-2 text-center text-sm font-medium text-fg-body focus-visible:outline-2 focus-visible:outline-focus"
								>
									<span className="relative transition-transform duration-200 group-hover:scale-125 group-focus-visible:scale-125 motion-reduce:transition-none">
										<AppIcon src={app.icon} />
										{badges[app.id] > 0 && <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-danger px-1.5 text-center text-xs font-semibold leading-5 text-white">{badges[app.id] > 99 ? "99+" : badges[app.id]}</span>}
									</span>
									<span className="w-full min-w-0 leading-tight [overflow-wrap:anywhere]">{t(app.labelKey as Parameters<typeof t>[0])}</span>
								</Link>
							</li>
						))}
					</ul>
				</div>
				{/* Room for the assistant box docked at the bottom, so the last app row scrolls clear of it.
				    On phones the stack above the box is taller (side-panel tab/pill lifted over the
				    box, this page's close button above those), so reserve more there. */}
				{assistant && !assistantHidden && <div aria-hidden="true" className="h-44 lg:h-36" />}
			</div>
			{assistant && !assistantHidden && (
				// Always the whole screen; the panel docks its message box at the bottom, below the grid.
				<div className="pointer-events-none absolute inset-0">
					<div
						className={`h-full w-full ${chat ? "pointer-events-auto" : ""}`}
						onFocus={() => setChatting(true)}
						onKeyDown={(event) => { if (event.key === "Escape" && !(event.target as HTMLElement).closest("[role=dialog]")) { setChatting(false); (document.activeElement as HTMLElement | null)?.blur(); } }}
					>
						<Suspense fallback={null}>
							<AgentPanel open variant="page" collapsed={!chat} headerSlot={headerSlot} fullSize={false} onClose={() => setChatting(false)} />
						</Suspense>
					</div>
				</div>
			)}
			{assistant && !chat && (
				<button
					type="button"
					onClick={() => { setAssistantHidden((hidden) => !hidden); setChatting(false); }}
				onContextMenu={(event) => {
					event.preventDefault();
					event.stopPropagation();
					openContextMenu({
						x: event.clientX,
						y: event.clientY,
						label: t("agent.assistant.open"),
						items: [
							...(assistantHidden
								? [{ label: t("agent.assistant.open"), icon: <Sparkles size={15} />, onSelect: () => { setAssistantHidden(false); setChatting(true); } }]
								: [
										{ label: t("contextMenu.open"), icon: <Sparkles size={15} />, onSelect: () => setChatting(true) },
										{ separator: true } as const,
										{ label: t("agent.assistant.close"), icon: <X size={15} />, onSelect: () => { setAssistantHidden(true); setChatting(false); } },
									]),
						],
					});
				}}
					aria-label={assistantHidden ? t("agent.assistant.open") : t("agent.assistant.close")}
					title={assistantHidden ? t("agent.assistant.open") : t("agent.assistant.close")}
					// Corner stack on phones, bottom up: assistant box, the side
				// panel's lifted tab/pill (bottom-20), then this button — at
				// bottom-28 it sat on that tab/pill and on the box once the
				// input grew past one line. Hidden, the sparkle button stays
				// below the lifted tab/pill instead. Desktop keeps its spots,
				// except the sparkle button clears the show-panel tab there.
					className={`absolute z-40 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 text-fg-muted shadow-sm backdrop-blur-xs transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus ${assistantHidden ? "bottom-5 right-5 lg:bottom-20" : "bottom-36 right-4 lg:bottom-28"}`}
				>
					{assistantHidden ? <Sparkles size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}
				</button>
			)}
		</div>
	);
}
