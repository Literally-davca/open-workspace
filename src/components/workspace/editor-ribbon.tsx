"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";

/**
 * Toolbar / Ribbon display modes shared across Docs, Sheets and Slides:
 * - "ribbon": Full Word/Office-style ribbon always visible
 * - "compact": Single-row compact toolbar
 * - "tabs-only": Only tab row visible; clicking a tab expands the panel until click outside
 * - "hidden": Ribbon hidden (Ctrl+Shift+F or top-right chevron to restore)
 */
export type EditorToolbarMode = "compact" | "ribbon" | "tabs-only" | "hidden";

export const EDITOR_TOOLBAR_MODE_STORAGE_KEY = "open-workspace:editor-toolbar-mode";
const CHANGE_EVENT = "open-workspace:editor-toolbar-mode-changed";

const VALID_MODES = new Set<EditorToolbarMode>(["compact", "ribbon", "tabs-only", "hidden"]);

let memoryMode: EditorToolbarMode | null = null;

function readStoredMode(): EditorToolbarMode {
	if (memoryMode) return memoryMode;
	try {
		const raw = localStorage.getItem(EDITOR_TOOLBAR_MODE_STORAGE_KEY) as EditorToolbarMode | null;
		return raw && VALID_MODES.has(raw) ? raw : "ribbon";
	} catch {
		return "ribbon";
	}
}

function subscribeMode(onStoreChange: () => void): () => void {
	const onStorage = (event: StorageEvent) => {
		if (event.key === EDITOR_TOOLBAR_MODE_STORAGE_KEY) {
			memoryMode = null;
			onStoreChange();
		}
	};
	window.addEventListener(CHANGE_EVENT, onStoreChange);
	window.addEventListener("storage", onStorage);
	return () => {
		window.removeEventListener(CHANGE_EVENT, onStoreChange);
		window.removeEventListener("storage", onStorage);
	};
}

function getServerMode(): EditorToolbarMode {
	return "ribbon";
}

export function useEditorToolbarMode(): [EditorToolbarMode, (mode: EditorToolbarMode) => void] {
	const mode = useSyncExternalStore(subscribeMode, readStoredMode, getServerMode);
	const update = useCallback((next: EditorToolbarMode) => {
		memoryMode = next;
		try {
			localStorage.setItem(EDITOR_TOOLBAR_MODE_STORAGE_KEY, next);
		} catch {
			// Blocked storage: in-memory copy still applies.
		}
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}, []);

	// Ctrl+Shift+F toggles hidden <-> ribbon
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
				e.preventDefault();
				const cur = readStoredMode();
				update(cur === "hidden" ? "ribbon" : "hidden");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [update]);

	return [mode, update];
}

export type EditorRibbonAccent = "blue" | "emerald" | "amber";

const ACCENT_ACTIVE: Record<EditorRibbonAccent, string> = {
	blue: "bg-blue-600/15 text-blue-700 dark:bg-blue-400/20 dark:text-blue-200",
	emerald: "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-200",
	amber: "bg-amber-500/20 text-amber-800 dark:bg-amber-400/20 dark:text-amber-200",
};

const ACCENT_TAB: Record<EditorRibbonAccent, string> = {
	blue: "border-blue-600 text-blue-700 dark:border-blue-400 dark:text-blue-200",
	emerald: "border-emerald-600 text-emerald-700 dark:border-emerald-400 dark:text-emerald-200",
	amber: "border-amber-500 text-amber-800 dark:border-amber-400 dark:text-amber-200",
};

/**
 * Right-side chevron dropdown replacing the old compact/ribbon pill switch.
 * Offers all 4 display modes: Full Ribbon, Compact, Tabs Only, and Hide Ribbon.
 */
export function EditorToolbarModeToggle({
	mode,
	onChange,
	className = "",
}: {
	mode: EditorToolbarMode;
	onChange: (mode: EditorToolbarMode) => void;
	className?: string;
}) {
	const { locale } = useLanguage();
	const cs = locale === "cs";
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<{ right: number; top: number } | null>(null);
	const btnRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const rect = btnRef.current?.getBoundingClientRect();
		if (rect) {
			setPos({
				right: Math.max(8, window.innerWidth - rect.right),
				top: rect.bottom + 6,
			});
		}
		const onDocClick = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!btnRef.current?.contains(target) && !menuRef.current?.contains(target)) {
				setOpen(false);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	const options: Array<{ value: EditorToolbarMode; label: string; hint: string }> = [
		{
			value: "ribbon",
			label: cs ? "Plný pás (Ribbon)" : "Full Ribbon",
			hint: cs ? "Záložky i všechny skupiny nástrojů vždy viditelné" : "Always show tabs and tool groups",
		},
		{
			value: "compact",
			label: cs ? "Jednořádkový pás" : "Single-line toolbar",
			hint: cs ? "Kompaktní lišta s nejčastějšími nástroji" : "Compact toolbar with core actions",
		},
		{
			value: "tabs-only",
			label: cs ? "Zobrazit jen záložky" : "Show tabs only",
			hint: cs ? "Pás se rozbalí po kliknutí na záložku a pak sbalí" : "Expand ribbon on tab click, collapse on blur",
		},
		{
			value: "hidden",
			label: cs ? "Skrýt pás (Ctrl+Shift+F)" : "Hide ribbon (Ctrl+Shift+F)",
			hint: cs ? "Maximální prostor pro dokument" : "Maximum space for the document",
		},
	];

	return (
		<span className={`relative inline-flex shrink-0 items-center ${className}`}>
			<button
				ref={btnRef}
				type="button"
				onClick={() => setOpen((o) => !o)}
				aria-haspopup="menu"
				aria-expanded={open}
				title={cs ? "Možnosti zobrazení pásu karet" : "Ribbon display options"}
				className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-line/80 bg-surface-subtle text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
			>
				{mode === "hidden" || mode === "tabs-only" ? (
					<ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
				) : (
					<ChevronUp size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
				)}
			</button>

			{open && pos && (
				<div
					ref={menuRef}
					role="menu"
					style={{ right: pos.right, top: pos.top }}
					className="ep-popover-in fixed z-[350] w-64 overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-2xl"
				>
					<p className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
						{cs ? "Zobrazení pásu karet" : "Ribbon display"}
					</p>
					{options.map((opt) => {
						const active = mode === opt.value;
						return (
							<button
								key={opt.value}
								type="button"
								role="menuitemradio"
								aria-checked={active}
								onClick={() => {
									onChange(opt.value);
									setOpen(false);
								}}
								className={`flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
									active ? "bg-accent/10 text-accent" : "text-fg hover:bg-surface-muted"
								}`}
							>
								<span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
									{active && <Check size={13} />}
								</span>
								<span className="min-w-0 flex-1">
									<span className="block text-xs font-semibold leading-snug">{opt.label}</span>
									<span className="block text-[10px] leading-snug text-fg-muted">{opt.hint}</span>
								</span>
							</button>
						);
					})}
				</div>
			)}
		</span>
	);
}

/**
 * One ribbon button. `large` stacks the glyph over the label like Word's
 * primary commands; the default is a small labelled row button for the
 * secondary commands inside a group.
 */
export function RibbonButton({
	label,
	glyph,
	title,
	onClick,
	disabled = false,
	active = false,
	large = false,
	accent = "blue",
}: {
	label: string;
	glyph?: ReactNode;
	title?: string;
	onClick: () => void;
	disabled?: boolean;
	active?: boolean;
	large?: boolean;
	accent?: EditorRibbonAccent;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			aria-pressed={active || undefined}
			title={title ?? label}
			className={
				large
					? `flex min-w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px] font-medium leading-tight transition-all duration-150 disabled:opacity-40 ${
							active
								? `${ACCENT_ACTIVE[accent]} shadow-2xs`
								: "text-fg-body hover:bg-surface hover:text-fg hover:shadow-2xs"
						}`
					: `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
							active ? ACCENT_ACTIVE[accent] : "text-fg-body hover:bg-surface hover:text-fg"
						}`
			}
		>
			{glyph && (
				<span aria-hidden="true" className={large ? "flex h-5 items-center text-base leading-none" : "flex items-center"}>
					{glyph}
				</span>
			)}
			<span className={large ? "max-w-20 text-center" : undefined}>{label}</span>
		</button>
	);
}

export type EditorRibbonGroup = {
	id: string;
	label: string;
	content: ReactNode;
};

export type EditorRibbonTab = {
	id: string;
	label: string;
	groups: EditorRibbonGroup[];
};

/**
 * Word/Office-style ribbon with:
 * - Animated directional slide+fade transitions between tabs (respects prefers-reduced-motion)
 * - Right-side chevron dropdown for all 4 display modes
 * - Clean labelled groups with subtle separators and elevated primary actions
 */
export function EditorRibbon({
	label,
	tabs,
	accent = "blue",
	mode,
	onModeChange,
}: {
	label: string;
	tabs: EditorRibbonTab[];
	accent?: EditorRibbonAccent;
	mode: EditorToolbarMode;
	onModeChange: (mode: EditorToolbarMode) => void;
}) {
	const [activeTabId, setActiveTabId] = useState<string | null>(null);
	const [slideDir, setSlideDir] = useState<"left" | "right" | "none">("none");
	const [tabsOnlyExpanded, setTabsOnlyExpanded] = useState(false);
	const rootRef = useRef<HTMLDivElement | null>(null);

	const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.id === activeTabId));
	const activeTab = tabs[activeIndex] ?? tabs[0];

	useEffect(() => {
		if (mode !== "tabs-only" || !tabsOnlyExpanded) return;
		const onDocClick = (e: MouseEvent) => {
			if (!rootRef.current?.contains(e.target as Node)) {
				setTabsOnlyExpanded(false);
			}
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") setTabsOnlyExpanded(false);
		};
		document.addEventListener("mousedown", onDocClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDocClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [mode, tabsOnlyExpanded]);

	if (!activeTab) return null;

	if (mode === "hidden") {
		return (
			<div className="flex justify-end py-0.5">
				<EditorToolbarModeToggle mode={mode} onChange={onModeChange} />
			</div>
		);
	}

	const selectTab = (tabId: string, nextIndex: number) => {
		if (tabId !== activeTab.id) {
			setSlideDir(nextIndex > activeIndex ? "left" : "right");
			setActiveTabId(tabId);
		}
		if (mode === "tabs-only") {
			setTabsOnlyExpanded((prev) => (tabId === activeTab.id ? !prev : true));
		}
	};

	const showPanel = mode === "ribbon" || (mode === "tabs-only" && tabsOnlyExpanded);

	return (
		<div
			ref={rootRef}
			role="toolbar"
			aria-label={label}
			data-ow-highlight="editor-ribbon"
			className="relative max-w-full overflow-visible rounded-2xl border border-line bg-surface shadow-2xs"
		>
			<style>{`
				@keyframes owRibbonSlideLeft {
					from { opacity: 0; transform: translateX(10px); }
					to { opacity: 1; transform: translateX(0); }
				}
				@keyframes owRibbonSlideRight {
					from { opacity: 0; transform: translateX(-10px); }
					to { opacity: 1; transform: translateX(0); }
				}
				.ow-ribbon-anim-left { animation: owRibbonSlideLeft 160ms cubic-bezier(0.2, 0.8, 0.2, 1); }
				.ow-ribbon-anim-right { animation: owRibbonSlideRight 160ms cubic-bezier(0.2, 0.8, 0.2, 1); }
				@media (prefers-reduced-motion: reduce) {
					.ow-ribbon-anim-left, .ow-ribbon-anim-right { animation: none; }
				}
			`}</style>
			<div className={`flex items-center gap-2 px-2.5 pt-1 ${showPanel ? "border-b border-line" : ""}`}>
				<div role="tablist" aria-label={label} className="ep-scroll-x flex min-w-0 flex-1 flex-nowrap items-end gap-0.5 overflow-x-auto">
					{tabs.map((tab, idx) => {
						const isSelected = tab.id === activeTab.id && showPanel;
						return (
							<button
								key={tab.id}
								type="button"
								role="tab"
								aria-selected={isSelected}
								onClick={() => selectTab(tab.id, idx)}
								className={`relative shrink-0 whitespace-nowrap rounded-t-lg border-b-2 px-3 py-1.5 text-[13px] transition-all duration-150 ${
									isSelected
										? `bg-surface-subtle/70 font-semibold ${ACCENT_TAB[accent]}`
										: "border-transparent text-fg-body hover:bg-surface-muted/70 hover:text-fg"
								}`}
							>
								{tab.label}
							</button>
						);
					})}
				</div>
				<EditorToolbarModeToggle mode={mode} onChange={onModeChange} className="mb-1" />
			</div>

			{showPanel && (
				<div
					key={activeTab.id}
					role="tabpanel"
					aria-label={activeTab.label}
					className={`ep-ribbon-scroll overflow-x-auto rounded-b-2xl bg-surface-subtle/60 ${
						mode === "tabs-only" ? "absolute inset-x-0 top-full z-40 border border-t-0 border-line bg-surface shadow-xl" : ""
					} ${slideDir === "left" ? "ow-ribbon-anim-left" : slideDir === "right" ? "ow-ribbon-anim-right" : ""}`}
				>
					<div className="flex min-h-[92px] w-max min-w-full items-stretch py-1">
						{activeTab.groups.map((group) => (
							<div
								key={group.id}
								role="group"
								aria-label={group.label}
								data-ow-highlight={`editor-ribbon-${group.id}`}
								className="flex shrink-0 flex-col border-r border-line/70 px-2 last:border-r-0"
							>
								<div className="flex flex-1 flex-wrap content-center items-center gap-x-1 gap-y-1 px-1 py-1">
									{group.content}
								</div>
								<p className="pb-0.5 text-center text-[10px] font-medium tracking-wide text-fg-muted">
									{group.label}
								</p>
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
}
