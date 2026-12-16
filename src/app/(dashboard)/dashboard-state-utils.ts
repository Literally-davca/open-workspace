const ASSISTANT_OPEN_KEY = "open-workspace:assistant-open-v2";
const ASSISTANT_FULL_SIZE_KEY = "open-workspace:assistant-full-size-v2";
const ASSISTANT_UPDATED_AT_KEY = "open-workspace:assistant-updated-at-v2";

export type AssistantPanelState = { open: boolean; fullSize: boolean; updatedAt: number };

function readUpdatedAt(key: string): number {
	const value = Number(localStorage.getItem(key));
	return Number.isFinite(value) && value > 0 ? value : 0;
}

export function readInitialAssistantPanelState(): AssistantPanelState {
	if (typeof window === "undefined") return { open: false, fullSize: false, updatedAt: 0 };
	try {
		return {
			open: localStorage.getItem(ASSISTANT_OPEN_KEY) === "true",
			fullSize: localStorage.getItem(ASSISTANT_FULL_SIZE_KEY) === "true",
			updatedAt: readUpdatedAt(ASSISTANT_UPDATED_AT_KEY),
		};
	} catch { return { open: false, fullSize: false, updatedAt: 0 }; }
}

/** The per-user copy, once the signed-in user is known; null when this user never set it here. */
export function readUserAssistantPanelState(userPrefix: string): AssistantPanelState | null {
	try {
		const open = localStorage.getItem(`${userPrefix}:assistant-open`);
		if (open === null) return null;
		return {
			open: open === "true",
			fullSize: localStorage.getItem(`${userPrefix}:assistant-full-size`) === "true",
			updatedAt: readUpdatedAt(`${userPrefix}:assistant-updated-at`),
		};
	} catch { return null; }
}

export function saveAssistantPanelState(open: boolean, fullSize: boolean, userPrefix: string | null, updatedAt = Date.now()) {
	try {
		localStorage.setItem(ASSISTANT_OPEN_KEY, String(open));
		localStorage.setItem(ASSISTANT_FULL_SIZE_KEY, String(fullSize));
		localStorage.setItem(ASSISTANT_UPDATED_AT_KEY, String(updatedAt));
		if (userPrefix) {
			localStorage.setItem(`${userPrefix}:assistant-open`, String(open));
			localStorage.setItem(`${userPrefix}:assistant-full-size`, String(fullSize));
			localStorage.setItem(`${userPrefix}:assistant-updated-at`, String(updatedAt));
		}
	} catch { /* Storage is optional. */ }
}
