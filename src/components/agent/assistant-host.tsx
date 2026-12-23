"use client";

/*
 * Shared assistant panel host (patch46 segment A): one window chrome for
 * every surface — docked right (beside the quick rail, publishing
 * --ep-assistant-offset), docked left, floating (drag + resize),
 * full-size, and a mobile bottom sheet/fullscreen. The header button
 * (workspace-app-controls / use-assistant-panel) toggles it; the FAB in
 * floating-assistant.tsx is only a fallback where no header is mounted.
 */

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Maximize2, Minimize2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { MailboxProvider } from "@/components/mailbox-provider";
import { ComposeProvider } from "@/components/compose/compose-context";
import { FloatingComposer } from "@/components/compose/floating-composer";
import { cn } from "@/lib/utils";

const AgentPanel = lazy(() => import("./agent-panel").then((module) => ({ default: module.AgentPanel })));

export type AssistantLayoutMode = "docked" | "floating";
export type AssistantDockSide = "right" | "left";

export type AssistantWindowPrefs = {
	mode: AssistantLayoutMode;
	side: AssistantDockSide;
	floatX: number;
	floatY: number;
	floatW: number;
	floatH: number;
};

const PREFS_KEY = "ep-workspace:assistant-window-prefs";

export function loadAssistantWindowPrefs(): AssistantWindowPrefs {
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

export function AssistantHost({
	open,
	fullSize,
	onClose,
	onToggleFullSize,
	editorSurface = false,
}: {
	open: boolean;
	fullSize: boolean;
	onClose: () => void;
	onToggleFullSize: () => void;
	editorSurface?: boolean;
}) {
	const { locale } = useLanguage();
	const isCs = locale.startsWith("cs");
	const [prefs, setPrefs] = useState<AssistantWindowPrefs>(loadAssistantWindowPrefs);
	const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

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

	// Publish the right-dock footprint so page content shrinks beside the
	// quick rail instead of sliding under the panel.
	useEffect(() => {
		const root = document.documentElement;
		const reserveRight = open && !fullSize && prefs.mode === "docked" && prefs.side === "right";
		const reserveLeft = open && !fullSize && prefs.mode === "docked" && prefs.side === "left";
		root.style.setProperty("--ep-assistant-offset", reserveRight ? "calc(min(390px, 100vw - 2rem) + 1rem)" : "0px");
		root.style.setProperty("--ep-assistant-offset-left", reserveLeft ? "calc(min(390px, 100vw - 2rem) + 1rem)" : "0px");
		return () => {
			root.style.setProperty("--ep-assistant-offset", "0px");
			root.style.setProperty("--ep-assistant-offset-left", "0px");
		};
	}, [open, fullSize, prefs.mode, prefs.side]);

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

	if (!open) return null;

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
								// Mobile: bottom sheet / fullscreen; desktop: docked panel.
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
									onToggleFullSize={onToggleFullSize}
									onClose={onClose}
								/>
							</Suspense>
						</div>
					</div>
					<FloatingComposer />
				</ComposeProvider>
			</MailboxProvider>
		</div>
	);
}
