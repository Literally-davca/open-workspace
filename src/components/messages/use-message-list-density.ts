import { useCallback, useLayoutEffect, useState } from "react";

/** How much vertical room each row of the message list takes. */
export type MessageListDensity = "default" | "comfortable" | "compact";

const STORAGE_KEY = "open-workspace:message-list-density";
const CHANGE_EVENT = "mailflare:message-list-density-changed";

function readStored(): MessageListDensity {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored === "comfortable" || stored === "compact" ? stored : "default";
	} catch {
		return "default";
	}
}

export function useMessageListDensity(): [MessageListDensity, (density: MessageListDensity) => void] {
	const [density, setDensity] = useState<MessageListDensity>("default");

	useLayoutEffect(() => {
		const sync = () => setDensity(readStored());
		sync();
		window.addEventListener(CHANGE_EVENT, sync);
		window.addEventListener("storage", sync);
		return () => {
			window.removeEventListener(CHANGE_EVENT, sync);
			window.removeEventListener("storage", sync);
		};
	}, []);

	const update = useCallback((next: MessageListDensity) => {
		try {
			localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// The preference still applies until this page is closed.
		}
		setDensity(next);
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}, []);

	return [density, update];
}
