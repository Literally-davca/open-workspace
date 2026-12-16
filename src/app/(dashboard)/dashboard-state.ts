"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { fetchCurrentUser } from "@/hooks/use-current-user";
import { authFetch } from "@/lib/auth/client";
import { readInitialAssistantPanelState, readUserAssistantPanelState, saveAssistantPanelState, type AssistantPanelState } from "./dashboard-state-utils";

/**
 * Whether the AI assistant side panel is open (and full size), remembered per user: localStorage
 * (global key for instant restore, per-user key once the account is known) mirrored to the
 * account's DB preference so it follows the user across devices. The newest `updatedAt` wins,
 * like the theme preference; a restore never restamps, only an actual toggle does.
 */
export function useDashboardState() {
	const [assistantOpen, setOpenRaw] = useState(false);
	const [assistantFullSize, setFullSizeRaw] = useState(false);
	const [updatedAt, setUpdatedAt] = useState(0);
	const [panelRestored, setPanelRestored] = useState(false);
	const [storagePrefix, setStoragePrefix] = useState<string | null>(null);
	const [dbReady, setDbReady] = useState(false);
	// The signature last known to be in the DB, so restores and DB-applied values are not pushed back.
	const syncedRef = useRef<string | null>(null);
	// Latest stamp, for the async DB load: a toggle made while it was in flight must win.
	const updatedAtRef = useRef(0);
	useEffect(() => { updatedAtRef.current = Math.max(updatedAtRef.current, updatedAt); }, [updatedAt]);
	const signature = (state: AssistantPanelState) => `${state.open}|${state.fullSize}|${state.updatedAt}`;

	const setAssistantOpen = useCallback((value: boolean | ((current: boolean) => boolean)) => {
		setUpdatedAt(Date.now());
		setOpenRaw(value);
	}, []);
	const setAssistantFullSize = useCallback((value: boolean | ((current: boolean) => boolean)) => {
		setUpdatedAt(Date.now());
		setFullSizeRaw(value);
	}, []);

	useLayoutEffect(() => {
		const saved = readInitialAssistantPanelState();
		// eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; restoring it in a lazy initialiser would mismatch the server-rendered markup.
		setOpenRaw(saved.open);
		setFullSizeRaw(saved.fullSize);
		setUpdatedAt(saved.updatedAt);
		setPanelRestored(true);
	}, []);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			const user = await fetchCurrentUser().catch(() => null);
			if (cancelled || !user?.id) return;
			const prefix = `mailflare-dashboard:${user.id}`;
			const initial = readInitialAssistantPanelState();
			const perUser = readUserAssistantPanelState(prefix);
			// The per-user copy wins over the global one unless the global one is newer (another
			// surface toggled before the user was known).
			const local = perUser && perUser.updatedAt >= initial.updatedAt ? perUser : initial;
			setOpenRaw(local.open);
			setFullSizeRaw(local.fullSize);
			setUpdatedAt(local.updatedAt);
			setStoragePrefix(prefix);
			try {
				const response = await authFetch("/api/profile/assistant-panel", { redirectOnUnauthorized: false });
				if (cancelled || !response.ok) return;
				const { preference } = (await response.json()) as { preference: AssistantPanelState };
				syncedRef.current = signature(preference);
				if (preference.updatedAt > local.updatedAt && preference.updatedAt > updatedAtRef.current) {
					setOpenRaw(preference.open);
					setFullSizeRaw(preference.fullSize);
					setUpdatedAt(preference.updatedAt);
				} else if (!local.updatedAt && (local.open || local.fullSize)) {
					// A pre-DB local choice: stamp it so the save effect migrates it to the account.
					setUpdatedAt(Date.now());
				}
			} catch { /* The DB copy is best-effort; localStorage already restored the panel. */ }
			if (!cancelled) setDbReady(true);
		})();
		return () => { cancelled = true; };
	}, []);

	useEffect(() => {
		if (!panelRestored) return;
		saveAssistantPanelState(assistantOpen, assistantFullSize, storagePrefix, updatedAt);
		if (!storagePrefix || !dbReady || !updatedAt) return;
		const state = { open: assistantOpen, fullSize: assistantFullSize, updatedAt };
		if (syncedRef.current === signature(state)) return;
		const timer = window.setTimeout(() => {
			void authFetch("/api/profile/assistant-panel", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(state),
				redirectOnUnauthorized: false,
			}).then(async (response) => {
				if (!response.ok) return;
				const { preference } = (await response.json()) as { preference: AssistantPanelState };
				syncedRef.current = signature(preference);
				// A newer choice from another device won; adopt it instead of fighting it.
				if (preference.updatedAt > state.updatedAt) {
					setOpenRaw(preference.open);
					setFullSizeRaw(preference.fullSize);
					setUpdatedAt(preference.updatedAt);
				}
			}).catch(() => undefined);
		}, 400);
		return () => window.clearTimeout(timer);
	}, [panelRestored, storagePrefix, dbReady, assistantOpen, assistantFullSize, updatedAt]);

	return { assistantOpen, setAssistantOpen, assistantFullSize, setAssistantFullSize };
}
