"use client";

import { useEffect, useState } from "react";
import { AUTH_SESSION_CHANGED_EVENT } from "@/lib/auth/client";
import type { MenuApp } from "@/lib/apps/availability-utils";

const CACHE_MS = 30_000;
let cached: { at: number; apps: Promise<MenuApp[]> } | null = null;
// Mounted screens, so a revalidation (focus return, module toggle) updates
// the launcher/apps menu in place instead of leaving the old app set on show.
const listeners = new Set<() => void>();

function loadApps(force = false): Promise<MenuApp[]> {
	if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.apps;
	const apps = fetch("/api/apps", { cache: "no-store" }).then(async (response) => {
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return ((await response.json()) as { apps: MenuApp[] }).apps;
	});
	const entry = { at: Date.now(), apps };
	cached = entry;
	apps.catch(() => {
		if (cached === entry) cached = null;
	});
	return apps;
}

/** Forget the answer, for example after the account changes or an admin toggles a module. */
export function resetVisibleApps(): void {
	cached = null;
	for (const listener of listeners) listener();
}

// Coming back to the tab is when a stale app set is noticed (an admin may
// have toggled modules, or names changed in a deploy): revalidate then.
if (typeof window !== "undefined") {
	const revalidate = () => {
		if (document.hidden || !cached || Date.now() - cached.at < CACHE_MS) return;
		cached = null;
		for (const listener of listeners) listener();
	};
	window.addEventListener("focus", revalidate);
	document.addEventListener("visibilitychange", revalidate);
}

let lastAccount: string | null = null;

// Signing in or out changes the answer.
if (typeof window !== "undefined") window.addEventListener(AUTH_SESSION_CHANGED_EVENT, resetVisibleApps);

/**
 * The apps this account can open, or null until known (and when the answer cannot be read), so a screen shows
 * what it showed before rather than hiding things on a failed request.
 */
export function useVisibleApps(accountKey?: string | null): MenuApp[] | null {
	return useVisibleAppsState(accountKey).apps;
}

/**
 * As useVisibleApps, but tells "still loading" apart from "could not be read", so a gate can
 * wait for the answer instead of flashing a disabled module's screen and then replacing it.
 */
export function useVisibleAppsState(accountKey?: string | null): { apps: MenuApp[] | null; failed: boolean } {
	const [state, setState] = useState<{ apps: MenuApp[] | null; failed: boolean }>({ apps: null, failed: false });
	useEffect(() => {
		let active = true;
		// A different account may see different apps. Only a change of account forgets the answer, so the screens
		// that ask at the same time share one request.
		if (accountKey) {
			if (lastAccount && lastAccount !== accountKey) cached = null;
			lastAccount = accountKey;
		}
		const load = () => {
			loadApps()
				.then((list) => {
					if (active) setState({ apps: list, failed: false });
				})
				.catch(() => {
					if (active) setState((current) => ({ apps: current.apps, failed: true }));
				});
		};
		load();
		listeners.add(load);
		return () => {
			active = false;
			listeners.delete(load);
		};
	}, [accountKey]);
	return state;
}
