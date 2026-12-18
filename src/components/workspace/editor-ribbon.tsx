"use client";

import { useCallback, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLanguage } from "@/components/language-provider";

/**
 * Compact toolbar vs Word-style ribbon for the native editors.
 *
 * The choice is one preference shared by Docs, Sheets and Slides and is
 * remembered in localStorage (there is no generic per-user settings store
 * to piggyback on — theme/assistant-panel each have their own table), so
 * it follows the browser, and every open editor/tab follows a change
 * immediately through a custom event + the `storage` event.
 */
export type EditorToolbarMode = "compact" | "ribbon";

export const EDITOR_TOOLBAR_MODE_STORAGE_KEY = "open-workspace:editor-toolbar-mode";
const CHANGE_EVENT = "open-workspace:editor-toolbar-mode-changed";

// In-memory copy so the toggle still applies for this page when
// localStorage is blocked (private mode); cleared when another tab
// changes the stored value.
let memoryMode: EditorToolbarMode | null = null;

function readStoredMode(): EditorToolbarMode {
	if (memoryMode) return memoryMode;
	try {
		return localStorage.getItem(EDITOR_TOOLBAR_MODE_STORAGE_KEY) === "ribbon" ? "ribbon" : "compact";
	} catch {
		return "compact";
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
	return "compact";
}

export function useEditorToolbarMode(): [EditorToolbarMode, (mode: EditorToolbarMode) => void] {
	const mode = useSyncExternalStore(subscribeMode, readStoredMode, getServerMode);
	const update = useCallback((next: EditorToolbarMode) => {
		memoryMode = next;
		try {
			localStorage.setItem(EDITOR_TOOLBAR_MODE_STORAGE_KEY, next);
		} catch {
			// Blocked storage: the in-memory copy above still applies.
		}
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}, []);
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

/** Segmented Compact | Ribbon switch, shown in the toolbar/ribbon itself. */
export function EditorToolbarModeToggle({
	mode,
	onChange,
	className = "",
}: {
	mode: EditorToolbarMode;
	onChange: (mode: EditorToolbarMode) => void;
	className?: string;
}) {
	const { t } = useLanguage();
	return (
		<span
			className={`inline-flex shrink-0 items-center rounded-full border border-line bg-surface-subtle p-0.5 ${className}`}
			role="group"
			aria-label={t("workspace.toolbar.mode")}
		>
			{(["compact", "ribbon"] as const).map((value) => (
				<button
					key={value}
					type="button"
					onClick={() => onChange(value)}
					aria-pressed={mode === value}
					className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
						mode === value ? "bg-surface text-fg shadow-2xs" : "text-fg-muted hover:text-fg"
					}`}
				>
					{t(value === "compact" ? "workspace.toolbar.compact" : "workspace.toolbar.ribbon")}
				</button>
			))}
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
	/** Icon or short text mark shown above (large) or before (small) the label. */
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
					? `flex min-w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium leading-tight transition-colors disabled:opacity-40 ${
							active ? ACCENT_ACTIVE[accent] : "text-fg-body hover:bg-surface-muted hover:text-fg"
						}`
					: `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
							active ? ACCENT_ACTIVE[accent] : "text-fg-body hover:bg-surface-muted hover:text-fg"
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
	/** Controls of the group; lay them out in rows/columns as needed. */
	content: ReactNode;
};

export type EditorRibbonTab = {
	id: string;
	label: string;
	groups: EditorRibbonGroup[];
};

/**
 * Word-style ribbon: a tab row (with the compact/ribbon switch on the
 * right) over a taller panel of labelled tool groups. Rendered inside
 * the sticky editor header via its `toolbar` slot, so it sticks exactly
 * like the compact toolbar. On narrow screens the tab row and the group
 * panel scroll horizontally instead of wrapping the header taller;
 * groups keep their Word-like side-by-side layout with the group name
 * under the tools.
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
	const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
	if (!activeTab) return null;
	return (
		<div role="toolbar" aria-label={label} className="max-w-full overflow-hidden rounded-2xl border border-line bg-surface">
			<div className="flex items-center gap-2 border-b border-line px-2 pt-1">
				<div role="tablist" aria-label={label} className="ep-scroll-x flex min-w-0 flex-1 flex-nowrap items-end gap-0.5 overflow-x-auto">
					{tabs.map((tab) => (
						<button
							key={tab.id}
							type="button"
							role="tab"
							aria-selected={tab.id === activeTab.id}
							onClick={() => setActiveTabId(tab.id)}
							className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-1.5 text-[13px] transition-colors ${
								tab.id === activeTab.id
									? `font-semibold ${ACCENT_TAB[accent]}`
									: "border-transparent text-fg-body hover:bg-surface-muted hover:text-fg"
							}`}
						>
							{tab.label}
						</button>
					))}
				</div>
				<EditorToolbarModeToggle mode={mode} onChange={onModeChange} className="mb-1" />
			</div>
			<div
				key={activeTab.id}
				role="tabpanel"
				aria-label={activeTab.label}
				// Visible thin scrollbar + w-max inner row: with the hidden
				// ep-scroll-x bar the last groups looked simply cut off at
				// the right edge, with no hint they could be scrolled to.
				className="ep-ribbon-scroll overflow-x-auto bg-surface-subtle/60"
			>
				<div className="flex min-h-24 w-max min-w-full items-stretch">
					{activeTab.groups.map((group) => (
						<div
							key={group.id}
							role="group"
							aria-label={group.label}
							className="flex shrink-0 flex-col border-r border-line/70 px-1.5 last:border-r-0"
						>
							<div className="flex flex-1 flex-wrap content-center items-center gap-x-0.5 gap-y-1 px-1 py-1.5">
								{group.content}
							</div>
							<p className="pb-1 text-center text-[10px] leading-tight text-fg-muted">{group.label}</p>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
