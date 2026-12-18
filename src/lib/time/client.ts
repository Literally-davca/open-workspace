"use client";

import { clearUserTimeZoneCache } from "./utils";

export const USER_TIME_ZONE_CHANGED_EVENT = "mailflare:user-time-zone-changed";

export function saveUserTimeZonePreference(userId: string, timeZone: string | null): void {
	const next = JSON.stringify({ userId, timeZone });
	let unchanged = false;
	try {
		unchanged = localStorage.getItem("mailflare-user-time-zone") === next;
		if (!unchanged) localStorage.setItem("mailflare-user-time-zone", next);
	} catch { /* Saving on the server remains authoritative. */ }
	// Always clear the cache: it may hold the device zone resolved before the
	// profile zone was known, even when storage already had the right value.
	// That mismatch (parse in one zone, display in another) shifted events.
	clearUserTimeZoneCache();
	if (!unchanged) window.dispatchEvent(new Event(USER_TIME_ZONE_CHANGED_EVENT));
}

export function clearUserTimeZonePreference(): void {
	try { localStorage.removeItem("mailflare-user-time-zone"); }
	catch { /* Storage is optional. */ }
	clearUserTimeZoneCache();
}
