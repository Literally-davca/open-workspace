"use client";

/*
 * Floating assistant entry point: the shared AssistantHost window plus a
 * FAB fallback for routes without an AppHeader assistant button. Header
 * buttons dispatch ep:assistant-toggle / ep:assistant-open.
 */

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Sparkles } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { useAssistantAvailability } from "@/app/(dashboard)/use-assistant-availability";
import { useDashboardState } from "@/app/(dashboard)/dashboard-state";
import { cn } from "@/lib/utils";
import { AssistantHost } from "./assistant-host";

const FLOATING_PREFIXES = [
	"/docs", "/sheets", "/slides", "/keep", "/tasks", "/chat", "/meet", "/forms",
	"/contacts", "/settings", "/shared-drives", "/automate", "/sites", "/mind",
	"/market", "/tables", "/dashboards", "/crm", "/accounting", "/warehouse",
	"/overview", "/calls", "/craft", "/help",
];

export function FloatingAssistant() {
	const pathname = usePathname() ?? "";
	const enabled = useAssistantAvailability();
	const onSurface = FLOATING_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
	if (!enabled || !onSurface) return null;
	return <FloatingAssistantPanel pathname={pathname} />;
}

function FloatingAssistantPanel({ pathname }: { pathname: string }) {
	const { t } = useLanguage();
	const { assistantOpen: open, setAssistantOpen: setOpen, assistantFullSize: fullSize, setAssistantFullSize: setFullSize } = useDashboardState();
	const [hasHeaderTrigger, setHasHeaderTrigger] = useState(true);
	const editorSurface = /^\/(docs|sheets|slides)\/.+/.test(pathname);

	// Detect whether the current page renders WorkspaceAppControls (header
	// button). If not, keep the FAB visible as a fallback.
	useEffect(() => {
		const check = () => setHasHeaderTrigger(Boolean(document.querySelector('[data-ep-header-assistant="1"]')));
		check();
		const id = window.setTimeout(check, 250);
		return () => window.clearTimeout(id);
	}, [pathname]);

	useEffect(() => {
		const onToggle = () => {
			setOpen((current) => !current);
			setFullSize(false);
		};
		const onOpen = () => setOpen(true);
		window.addEventListener("ep:assistant-toggle", onToggle);
		window.addEventListener("ep:assistant-open", onOpen);
		return () => {
			window.removeEventListener("ep:assistant-toggle", onToggle);
			window.removeEventListener("ep:assistant-open", onOpen);
		};
	}, [setOpen, setFullSize]);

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
			<AssistantHost
				open={open}
				fullSize={fullSize}
				editorSurface={editorSurface}
				onToggleFullSize={() => setFullSize((current) => !current)}
				onClose={() => { setOpen(false); setFullSize(false); }}
			/>
			{!hasHeaderTrigger ? (
				<button
					type="button"
					onClick={() => { setOpen((current) => !current); setFullSize(false); }}
					aria-expanded={open}
					aria-controls="email-assistant-panel"
					aria-label={open ? t("agent.assistant.close") : t("agent.assistant.open")}
					title={open ? t("agent.assistant.close") : t("agent.assistant.open")}
					className={cn(
						"fixed bottom-[max(5rem,var(--ep-fab-min-bottom,0px))] right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--ep-border-subtle)] bg-surface/95 shadow-lg backdrop-blur-xs transition-[bottom,right,background-color,color,transform] duration-200 ease-[var(--ep-ease-out)] hover:bg-surface-muted active:scale-[0.97] lg:right-[calc(var(--ep-right-rail-width)+1rem)]",
						open ? "text-blue-700" : "text-fg-muted hover:text-fg",
					)}
				>
					<Sparkles className="h-5 w-5" aria-hidden="true" />
				</button>
			) : null}
		</>
	);
}
