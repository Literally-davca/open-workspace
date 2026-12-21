"use client";

import { useCallback, useEffect, useState } from "react";
import { authFetch } from "@/lib/auth/client";

const CACHE_KEY = "ep-workspace:hide-templates";
const listeners = new Set<(hidden: boolean) => void>();

function readCached(): boolean {
	if (typeof window === "undefined") return false;
	try {
		return localStorage.getItem(CACHE_KEY) === "1";
	} catch {
		return false;
	}
}

function broadcast(hidden: boolean) {
	try {
		localStorage.setItem(CACHE_KEY, hidden ? "1" : "0");
	} catch {
		// ignore
	}
	for (const fn of listeners) fn(hidden);
}

/**
 * Shared global hide-templates preference (server-synced via /api/profile/templates-pref,
 * with localStorage cache for zero-flash rendering across Docs, Sheets, Slides, Forms,
 * Mind, Dashboards, and Automate). Email canned templates stay separate.
 */
export function useHideTemplates() {
	const [hidden, setHiddenState] = useState<boolean>(readCached);
	const [instanceDefault, setInstanceDefault] = useState<boolean>(false);

	useEffect(() => {
		let active = true;
		listeners.add(setHiddenState);
		authFetch("/api/profile/templates-pref", { cache: "no-store" })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as { hidden?: boolean; instanceDefault?: boolean };
				if (active && typeof data.hidden === "boolean") {
					setInstanceDefault(Boolean(data.instanceDefault));
					broadcast(data.hidden);
				}
			})
			.catch(() => {});
		return () => {
			active = false;
			listeners.delete(setHiddenState);
		};
	}, []);

	const setHidden = useCallback(async (next: boolean) => {
		broadcast(next);
		try {
			await authFetch("/api/profile/templates-pref", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ hidden: next }),
			});
		} catch {
			// optimistic state already applied
		}
	}, []);

	return { hidden, instanceDefault, setHidden };
}
