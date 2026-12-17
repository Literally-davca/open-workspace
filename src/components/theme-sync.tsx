"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { authFetch } from "@/lib/auth/client";
import {
	applyThemePreferences,
	parseThemePreferences,
	readThemePreferences,
	saveThemePreferences,
	THEME_CHANGED_EVENT,
	type ThemeChangeSource,
	type ThemePreferences,
} from "@/components/theme-utils";

/**
 * Keeps the applied theme in step with the saved preference:
 * - the per-app override for the current route (re-applied on navigation),
 * - the OS setting while the preference is "system",
 * - other tabs (storage event),
 * - the account copy (`/api/profile/theme`): local changes are pushed up,
 *   and on load the newer of localStorage vs the account wins, so a theme
 *   picked on another device follows the user. The bootstrap script already
 *   applied the localStorage copy before paint, so this never flashes.
 */
export function ThemeSync() {
	const pathname = usePathname() ?? "/";
	const pathnameRef = useRef(pathname);
	pathnameRef.current = pathname;

	// Route changes can cross into an app with its own override.
	useEffect(() => {
		applyThemePreferences(readThemePreferences(), pathname);
	}, [pathname]);

	useEffect(() => {
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		const sync = () => applyThemePreferences(readThemePreferences(), pathnameRef.current);
		sync();
		media.addEventListener("change", sync);
		window.addEventListener("storage", sync);

		let pushTimer: ReturnType<typeof setTimeout> | null = null;
		const pushToAccount = (preferences: ThemePreferences) => {
			if (pushTimer) clearTimeout(pushTimer);
			// Debounce: picking through themes in settings is one write, not six.
			pushTimer = setTimeout(() => {
				void authFetch("/api/profile/theme", {
					// Signed-out pages keep the local theme; a 401 must not
					// bounce them to /login (it reload-loops there).
					redirectOnUnauthorized: false,
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(preferences),
				}).catch(() => undefined);
			}, 400);
		};
		const onThemeChanged = (event: Event) => {
			const detail = (event as CustomEvent<{ preferences: ThemePreferences; source: ThemeChangeSource }>).detail;
			if (detail?.source === "local") pushToAccount(detail.preferences);
		};
		window.addEventListener(THEME_CHANGED_EVENT, onThemeChanged);

		// Reconcile with the account copy once per load. Signed-out pages get a
		// 401 and keep the local theme.
		let cancelled = false;
		void (async () => {
			try {
				const response = await authFetch("/api/profile/theme", { redirectOnUnauthorized: false });
				if (!response.ok || cancelled) return;
				const data = (await response.json()) as { preferences?: unknown };
				const account = parseThemePreferences(data.preferences);
				if (!account || cancelled) return;
				const local = readThemePreferences();
				if (account.updatedAt > local.updatedAt) {
					saveThemePreferences(account, "account");
				} else if (local.updatedAt > account.updatedAt) {
					pushToAccount(local);
				}
			} catch {
				// Offline or signed out: the local copy stands.
			}
		})();

		return () => {
			cancelled = true;
			if (pushTimer) clearTimeout(pushTimer);
			media.removeEventListener("change", sync);
			window.removeEventListener("storage", sync);
			window.removeEventListener(THEME_CHANGED_EVENT, onThemeChanged);
		};
	}, []);

	return null;
}
