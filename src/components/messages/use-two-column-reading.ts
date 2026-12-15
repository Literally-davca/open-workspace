import { useCallback, useLayoutEffect, useState } from "react";

/** Where the reading pane sits: beside the list, below it, or not at all. */
export type ReadingPaneMode = "right" | "bottom" | "off";

const STORAGE_KEY = "open-workspace:reading-pane-mode-v1";
/** The boolean preference this replaced: "on" meant the pane on the right. */
const LEGACY_STORAGE_KEY = "open-workspace:two-column-reading-v2";
const CHANGE_EVENT = "mailflare:reading-pane-mode-changed";
const LEGACY_CHANGE_EVENT = "mailflare:two-column-reading-changed";

function readStored(): ReadingPaneMode {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === "right" || stored === "bottom" || stored === "off") return stored;
		// Migrate the old boolean preference on first read.
		return localStorage.getItem(LEGACY_STORAGE_KEY) === "on" ? "right" : "off";
	} catch {
		return "off";
	}
}

export function useReadingPaneMode(): [ReadingPaneMode, (mode: ReadingPaneMode) => void] {
	const [mode, setMode] = useState<ReadingPaneMode>("off");

	useLayoutEffect(() => {
		const sync = () => setMode(readStored());
		sync();
		window.addEventListener(CHANGE_EVENT, sync);
		window.addEventListener(LEGACY_CHANGE_EVENT, sync);
		window.addEventListener("storage", sync);
		return () => {
			window.removeEventListener(CHANGE_EVENT, sync);
			window.removeEventListener(LEGACY_CHANGE_EVENT, sync);
			window.removeEventListener("storage", sync);
		};
	}, []);

	const update = useCallback((next: ReadingPaneMode) => {
		try {
			localStorage.setItem(STORAGE_KEY, next);
			// Keep the legacy key in step for anything still reading it.
			localStorage.setItem(LEGACY_STORAGE_KEY, next === "right" ? "on" : "off");
		} catch {
			// The preference still applies until this page is closed.
		}
		setMode(next);
		window.dispatchEvent(new Event(CHANGE_EVENT));
		window.dispatchEvent(new Event(LEGACY_CHANGE_EVENT));
	}, []);

	return [mode, update];
}

/** Backwards-compatible boolean view: true only for the right-hand pane. */
export function useTwoColumnReading(): [boolean, (enabled: boolean) => void] {
	const [mode, setMode] = useReadingPaneMode();
	const update = useCallback((enabled: boolean) => setMode(enabled ? "right" : "off"), [setMode]);
	return [mode === "right", update];
}
