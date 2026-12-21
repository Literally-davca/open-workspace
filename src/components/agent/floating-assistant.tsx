"use client";

import { lazy, Suspense, useEffect } from "react";
import { usePathname } from "next/navigation";
import { Sparkles } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { ComposeProvider } from "@/components/compose/compose-context";
import { FloatingComposer } from "@/components/compose/floating-composer";
import { useAssistantAvailability } from "@/app/(dashboard)/use-assistant-availability";
import { useDashboardState } from "@/app/(dashboard)/dashboard-state";
import { cn } from "@/lib/utils";

// Only downloaded when the assistant is opened on one of these surfaces.
const AgentPanel = lazy(() => import("./agent-panel").then((module) => ({ default: module.AgentPanel })));

/**
 * Surfaces whose layout has no assistant button of its own. Mail, Drive, Calendar, Admin and the
 * launcher already place the panel in their header (OpenGuard/OpenVault live in Admin, so they
 * get that header panel too), so they are not listed here; every other app
 * (Docs, Sheets, Slides, Keep, Tasks, Chat, Meet, Forms, Contacts, OpenAutomate and the newer
 * OpenSites/OpenMind/OpenMarket, plus Overview, Calls and Craft,
 * whose headers use the default controls without an AI button) gets this right-edge drawer.
 */
const FLOATING_PREFIXES = ["/docs", "/sheets", "/slides", "/keep", "/tasks", "/chat", "/meet", "/forms", "/contacts", "/settings", "/shared-drives", "/automate", "/sites", "/mind", "/market", "/tables", "/dashboards", "/crm", "/accounting", "/warehouse", "/overview", "/calls", "/craft"];

/**
 * Floating AI assistant side panel for the surfaces without a header button. It is gated only by
 * the assistant's own availability (admin toggle; the panel explains a missing AI provider), never
 * by the Mail app: with no mailbox selected the chat is workspace-scoped. Open/full-size state is
 * the shared per-user preference, so the panel stays as the user left it across apps and devices.
 */
export function FloatingAssistant() {
	const pathname = usePathname() ?? "";
	const enabled = useAssistantAvailability();
	const onSurface = FLOATING_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
	// The state hook lives in the inner component so it only runs on these surfaces: it must not
	// fight the inline panel's copy in Mail/Drive/Calendar, and remounting on the way back from
	// there re-reads the remembered state instead of holding a stale one.
	if (!enabled || !onSurface) return null;
	return <FloatingAssistantPanel pathname={pathname} />;
}

function FloatingAssistantPanel({ pathname }: { pathname: string }) {
	const { t } = useLanguage();
	const { assistantOpen: open, setAssistantOpen: setOpen, assistantFullSize: fullSize, setAssistantFullSize: setFullSize } = useDashboardState();
	// Chat and Meet keep their own bottom bar; the toggle and drawer sit above it.
	const lifted = pathname.startsWith("/chat") || pathname.startsWith("/meet");
	// Open editors keep a status bar along the bottom edge (Docs
	// words/Editing/zoom, Sheets sheet tabs + zoom, Slides status): at
	// the default lg:bottom-6 the FAB sat right on top of its right end.
	// Lift toggle and drawer clear of that bar on editor routes only —
	// the hub pages have no status bar and keep the lower spot.
	const editorSurface = /^\/(docs|sheets|slides)\/.+/.test(pathname);

	// Publish the drawer's footprint so editor layouts can pad their right
	// edge by it (see --ep-assistant-offset in globals.css): the drawer then
	// sits beside the ribbon/formula bar/status bar instead of over them.
	// Full-size intentionally covers everything, so it reserves nothing.
	useEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--ep-assistant-offset", open && !fullSize ? "calc(min(390px, 100vw - 2rem) + 2rem)" : "0px");
		return () => root.style.setProperty("--ep-assistant-offset", "0px");
	}, [open, fullSize]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return;
			if (event.key === "Escape") {
				setOpen(false);
				setFullSize(false);
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [open, setOpen, setFullSize]);

	return (
		<>
			{open && (
				<div
					className={cn(
						"ep-drawer-in fixed z-40 transition-[bottom] duration-200 ease-[var(--ep-ease-out)] motion-reduce:animate-none motion-reduce:transition-none",
						fullSize
							? "inset-3 sm:inset-4"
							: cn(
									// Bottom clears the toggle below it; when the side panel
									// owns the corner (--ep-fab-min-bottom, globals.css) the
									// toggle lifts above that occupant and the drawer lifts
									// by the same amount, keeping the gap between them.
									"inset-x-3 top-20 bottom-[max(9rem,calc(var(--ep-fab-min-bottom,0px)+3.75rem))] sm:inset-x-auto sm:right-4 sm:w-[min(390px,calc(100vw-2rem))]",
									// Open editors stack title/menus + ribbon above the canvas;
									// at top-20 the drawer covered the toolbar's right end.
									editorSurface && "lg:top-[12.5rem]",
									lifted
										? "lg:bottom-[max(10rem,calc(var(--ep-fab-min-bottom,0px)+3.75rem))] lg:right-[calc(var(--ep-right-rail-width)+1rem)]"
										: editorSurface
											? "lg:bottom-[max(8rem,calc(var(--ep-fab-min-bottom,0px)+3.75rem))] lg:right-[calc(var(--ep-right-rail-width)+1rem)]"
											: "lg:bottom-[max(6rem,calc(var(--ep-fab-min-bottom,0px)+3.75rem))] lg:right-[calc(var(--ep-right-rail-width)+1rem)]",
								),
					)}
				>
					<MailboxProvider>
						<ComposeProvider>
							<Suspense fallback={null}>
								<AgentPanel
									open={open}
									fullSize={fullSize}
									onToggleFullSize={() => setFullSize((current) => !current)}
									onClose={() => { setOpen(false); setFullSize(false); }}
								/>
							</Suspense>
							<FloatingComposer />
						</ComposeProvider>
					</MailboxProvider>
				</div>
			)}
			<button
				type="button"
				onClick={() => { setOpen((current) => !current); setFullSize(false); }}
				aria-expanded={open}
				aria-controls="email-assistant-panel"
				aria-label={open ? t("agent.assistant.close") : t("agent.assistant.open")}
				title={open ? t("agent.assistant.close") : t("agent.assistant.open")}
				className={cn(
					// --ep-fab-min-bottom is the shared corner slot: the side panel
					// raises it when its show-panel tab (rail hidden) or mobile
					// companion pill occupies this corner, so the two round buttons
					// stack with a gap instead of overlapping. With the desktop
					// rail visible it stays 0 and the button sits left of the rail.
					"fixed bottom-[max(5rem,var(--ep-fab-min-bottom,0px))] right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 shadow-lg backdrop-blur-xs transition-[bottom,right,background-color,color,transform] duration-200 ease-[var(--ep-ease-out)] motion-reduce:transition-none hover:bg-surface-muted active:scale-[0.97] lg:right-[calc(var(--ep-right-rail-width)+1rem)]",
					lifted
						? "lg:bottom-[max(6rem,var(--ep-fab-min-bottom,0px))]"
						: editorSurface
							? "lg:bottom-[max(3.5rem,var(--ep-fab-min-bottom,0px))]"
							: "lg:bottom-[max(1.5rem,var(--ep-fab-min-bottom,0px))]",
					open ? "text-blue-700" : "text-fg-muted hover:text-fg",
				)}
			>
				<Sparkles className="h-5 w-5" aria-hidden="true" />
			</button>
		</>
	);
}
