"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ArrowLeft, ArrowRight, Maximize2, Minimize2, Sparkles } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { ComposeProvider } from "@/components/compose/compose-context";
import { FloatingComposer } from "@/components/compose/floating-composer";
import { useAssistantAvailability } from "@/app/(dashboard)/use-assistant-availability";
import { useDashboardState } from "@/app/(dashboard)/dashboard-state";
import { cn } from "@/lib/utils";

const AgentPanel = lazy(() => import("./agent-panel").then((module) => ({ default: module.AgentPanel })));

const FLOATING_PREFIXES = [
	"/docs", "/sheets", "/slides", "/keep", "/tasks", "/chat", "/meet", "/forms",
	"/contacts", "/settings", "/shared-drives", "/automate", "/sites", "/mind",
	"/market", "/tables", "/dashboards", "/crm", "/accounting", "/warehouse",
	"/overview", "/calls", "/craft", "/help",
];

type AssistantLayoutMode = "docked" | "floating";
type AssistantDockSide = "right" | "left";

type AssistantWindowPrefs = {
	mode: AssistantLayoutMode;
	side: AssistantDockSide;
	floatX: number;
	floatY: number;
	floatW: number;
	floatH: number;
};

const PREFS_KEY = "ep-workspace:assistant-window-prefs";

function loadWindowPrefs(): AssistantWindowPrefs {
	if (typeof window === "undefined") {
		return { mode: "docked", side: "right", floatX: 80, floatY: 84, floatW: 420, floatH: 600 };
	}
	try {
		const raw = localStorage.getItem(PREFS_KEY);
		if (!raw) return { mode: "docked", side: "right", floatX: Math.max(24, window.innerWidth - 460), floatY: 84, floatW: 420, floatH: Math.min(640, window.innerHeight - 120) };
		const parsed = JSON.parse(raw) as Partial<AssistantWindowPrefs>;
		return {
			mode: parsed.mode === "floating" ? "floating" : "docked",
			side: parsed.side === "left" ? "left" : "right",
			floatX: typeof parsed.floatX === "number" ? Math.max(12, Math.min(parsed.floatX, window.innerWidth - 320)) : 80,
			floatY: typeof parsed.floatY === "number" ? Math.max(12, Math.min(parsed.floatY, window.innerHeight - 200)) : 84,
			floatW: typeof parsed.floatW === "number" ? Math.max(340, Math.min(parsed.floatW, 760)) : 420,
			floatH: typeof parsed.floatH === "number" ? Math.max(360, Math.min(parsed.floatH, window.innerHeight - 40)) : 600,
		};
	} catch {
		return { mode: "docked", side: "right", floatX: 80, floatY: 84, floatW: 420, floatH: 600 };
	}
}

export function FloatingAssistant() {
	const pathname = usePathname() ?? "";
	const enabled = useAssistantAvailability();
	const onSurface = FLOATING_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
	if (!enabled || !onSurface) return null;
	return <FloatingAssistantPanel pathname={pathname} />;
}

function FloatingAssistantPanel({ pathname }: { pathname: string }) {
	const { t, locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const { assistantOpen: open, setAssistantOpen: setOpen, assistantFullSize: fullSize, setAssistantFullSize: setFullSize } = useDashboardState();
	const [prefs, setPrefs] = useState<AssistantWindowPrefs>(loadWindowPrefs);
	const [hasHeaderTrigger, setHasHeaderTrigger] = useState(true);
	const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

	const editorSurface = /^\/(docs|sheets|slides)\/.+/.test(pathname);

	// Detect whether the current page renders WorkspaceAppControls (header button).
	// If not, keep the FAB visible as a fallback.
	useEffect(() => {
		const check = () => setHasHeaderTrigger(Boolean(document.querySelector('[data-ep-header-assistant="1"]')));
		check();
		const id = window.setTimeout(check, 250);
		return () => window.clearTimeout(id);
	}, [pathname]);

	// Listen for header button toggle events.
	useEffect(() => {
		const onToggle = () => {
			setOpen((current) => !current);
			setFullSize(false);
		};
		const onOpen = () => {
			setOpen(true);
		};
		window.addEventListener("ep:assistant-toggle", onToggle);
		window.addEventListener("ep:assistant-open", onOpen);
		return () => {
			window.removeEventListener("ep:assistant-toggle", onToggle);
			window.removeEventListener("ep:assistant-open", onOpen);
		};
	}, [setOpen, setFullSize]);

	const updatePrefs = (patch: Partial<AssistantWindowPrefs>) => {
		setPrefs((prev) => {
			const next = { ...prev, ...patch };
			try {
				localStorage.setItem(PREFS_KEY, JSON.stringify(next));
			} catch {
				// ignore storage quota errors
			}
			return next;
		});
	};

	// Publish right-dock footprint so page content shrinks cleanly beside the rail without overlap.
	useEffect(() => {
		const root = document.documentElement;
		const reserveRight = open && !fullSize && prefs.mode === "docked" && prefs.side === "right";
		root.style.setProperty("--ep-assistant-offset", reserveRight ? "calc(min(390px, 100vw - 2rem) + 1rem)" : "0px");
		return () => root.style.setProperty("--ep-assistant-offset", "0px");
	}, [open, fullSize, prefs.mode, prefs.side]);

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

	// Dragging for floating window mode
	useEffect(() => {
		const onMove = (event: MouseEvent) => {
			if (!dragRef.current) return;
			const dx = event.clientX - dragRef.current.startX;
			const dy = event.clientY - dragRef.current.startY;
			updatePrefs({
				floatX: Math.max(12, Math.min(dragRef.current.origX + dx, window.innerWidth - 320)),
				floatY: Math.max(12, Math.min(dragRef.current.origY + dy, window.innerHeight - 120)),
			});
		};
		const onUp = () => {
			dragRef.current = null;
		};
		window.addEventListener("mousemove", onMove);
		window.addEventListener("mouseup", onUp);
		return () => {
			window.removeEventListener("mousemove", onMove);
			window.removeEventListener("mouseup", onUp);
		};
	}, []);

	const isFloating = !fullSize && prefs.mode === "floating";
	const isDockedLeft = !fullSize && prefs.mode === "docked" && prefs.side === "left";

	const modeControls = (
		<div
			className="flex items-center gap-1"
			onMouseDown={(event) => {
				if (!isFloating) return;
				dragRef.current = { startX: event.clientX, startY: event.clientY, origX: prefs.floatX, origY: prefs.floatY };
			}}
		>
			{!fullSize && prefs.mode === "docked" ? (
				<button
					type="button"
					onClick={() => updatePrefs({ side: prefs.side === "right" ? "left" : "right" })}
					title={prefs.side === "right" ? (isCs ? "Přesunout vlevo" : "Move to left") : (isCs ? "Přesunout vpravo" : "Move to right")}
					className="flex h-7 w-7 items-center justify-center rounded-full text-fg-muted hover:bg-surface-muted hover:text-fg"
				>
					{prefs.side === "right" ? <ArrowLeft size={14} /> : <ArrowRight size={14} />}
				</button>
			) : null}
			{!fullSize ? (
				<button
					type="button"
					onClick={() => updatePrefs({ mode: prefs.mode === "docked" ? "floating" : "docked" })}
					title={prefs.mode === "docked" ? (isCs ? "Přepnout na plovoucí okno" : "Switch to floating window") : (isCs ? "Ukotvit ke kraji" : "Dock to side")}
					className="flex h-7 items-center gap-1 rounded-full border border-line px-2 text-[11px] font-medium text-fg-secondary hover:bg-surface-muted"
				>
					{prefs.mode === "docked" ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
					<span>{prefs.mode === "docked" ? (isCs ? "Plovoucí" : "Float") : (isCs ? "Ukotvit" : "Dock")}</span>
				</button>
			) : null}
		</div>
	);

	return (
		<>
			{open && (
				<div
					style={
						isFloating
							? { left: prefs.floatX, top: prefs.floatY, width: prefs.floatW, height: prefs.floatH, resize: "both", overflow: "hidden" }
							: undefined
					}
					className={cn(
						"ep-drawer-in fixed z-40 transition-[left,right,top,bottom] duration-200 ease-[var(--ep-ease-out)] motion-reduce:animate-none motion-reduce:transition-none",
						fullSize
							? "inset-3 sm:inset-4"
							: isFloating
								? "rounded-2xl shadow-2xl max-md:inset-x-2 max-md:top-16 max-md:bottom-2 max-md:!left-2 max-md:!top-16 max-md:!h-auto max-md:!w-auto"
								: cn(
									"inset-x-2 bottom-2 top-16 sm:inset-x-auto sm:top-[4.5rem] sm:bottom-3 sm:w-[min(390px,calc(100vw-2rem))]",
									editorSurface && "lg:top-[12rem]",
									isDockedLeft
										? "sm:left-3"
										: "sm:right-3 lg:right-[calc(var(--ep-right-rail-width)+0.75rem)]",
								),
					)}
				>
					<MailboxProvider>
						<ComposeProvider>
							<div className="flex h-full flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
								<div className="flex items-center justify-between border-b border-line bg-canvas/80 px-2.5 py-1.5">
									<span className="text-[11px] font-medium text-fg-muted">{isCs ? "Asistent" : "Assistant"}</span>
									{modeControls}
								</div>
								<div className="min-h-0 flex-1">
									<Suspense fallback={null}>
										<AgentPanel
											open={open}
											fullSize={fullSize}
											onToggleFullSize={() => setFullSize((current) => !current)}
											onClose={() => { setOpen(false); setFullSize(false); }}
										/>
									</Suspense>
								</div>
							</div>
							<FloatingComposer />
						</ComposeProvider>
					</MailboxProvider>
				</div>
			)}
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
